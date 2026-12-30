import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { join } from 'node:path'
import type { Song, Track } from '../types.ts'
import type { SavedScore } from './scores.ts'

const submissionBudget = 512 * 1024 ** 2
const maxEntries = 500
const adminIdle = 30*60000
export const adminLifetime = 12*3600000

export class Database {
  private readonly sql: DatabaseSync
  private readonly dataVersion: StatementSync

  constructor(root: string) {
    const db = this.sql = new DatabaseSync(join(root,'move.sqlite'))
    const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size)
    db.exec(`PRAGMA busy_timeout=5000;
      PRAGMA max_page_count=${Math.floor(1024 ** 3/pageSize)};
      PRAGMA journal_mode=WAL;
      PRAGMA journal_size_limit=16777216;
      -- Revoke the former year-long admin grants. Guest identity lives in a separate cookie.
      DROP TABLE IF EXISTS sessions;
      CREATE TABLE IF NOT EXISTS admin_sessions (id TEXT PRIMARY KEY, expires INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS submissions (id INTEGER PRIMARY KEY, session TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP,
        song TEXT NOT NULL, track TEXT, status TEXT DEFAULT 'new');
      CREATE UNIQUE INDEX IF NOT EXISTS submission_ids ON submissions(json_extract(song,'$.submissionId'));
      CREATE TABLE IF NOT EXISTS support (id INTEGER PRIMARY KEY AUTOINCREMENT, created TEXT DEFAULT CURRENT_TIMESTAMP,
        email TEXT NOT NULL, message TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (song TEXT, session TEXT, action TEXT, created TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE INDEX IF NOT EXISTS song_events ON events(song,action);
      CREATE TABLE IF NOT EXISTS high_scores (
        song TEXT NOT NULL, player BLOB NOT NULL, name TEXT NOT NULL, points INTEGER NOT NULL,
        UNIQUE(song,player));
      CREATE INDEX IF NOT EXISTS published_names ON high_scores(name);
      CREATE TABLE IF NOT EXISTS score_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT, created TEXT DEFAULT CURRENT_TIMESTAMP,
        song TEXT NOT NULL, player BLOB NOT NULL, name TEXT NOT NULL, points INTEGER NOT NULL,
        UNIQUE(song,player));
      CREATE TABLE IF NOT EXISTS score_digest (id INTEGER PRIMARY KEY, day TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS catalog (id TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS track_assets (name TEXT PRIMARY KEY, body BLOB NOT NULL);`)
    // Older versions queued even names already visible in the hall.
    this.transaction(()=>{
      const known = db.prepare(`SELECT DISTINCT name FROM score_queue q
        WHERE EXISTS (SELECT 1 FROM high_scores h WHERE h.name=q.name)`).all()
      for (const {name} of known) this.publishName(String(name))
    })
    this.expireAdmins(Date.now())
    this.dataVersion = db.prepare('PRAGMA data_version')
  }

  close() { this.sql.close() }
  check() { this.sql.prepare('SELECT 1').get() }
  version() { return Number(this.dataVersion.get()!.data_version) }

  songs(): Song[] {
    return this.sql.prepare('SELECT data FROM catalog').all().map(row=>JSON.parse(String(row.data)))
  }

  private transaction<T>(write:()=>T) {
    const db = this.sql
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  saveTrack(song: Song, files: {name:string,body:Buffer}[]) {
    this.transaction(()=>{
      const save = this.sql.prepare('INSERT OR IGNORE INTO track_assets(name,body) VALUES (?,?)')
      for (const {name,body} of files) save.run(name,body)
      this.sql.prepare('INSERT INTO catalog(id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
        .run(song.id,JSON.stringify(song))
    })
  }

  asset(name:string) {
    const row = this.sql.prepare('SELECT body FROM track_assets WHERE name=?').get(name)
    return row && Buffer.from(row.body as Uint8Array)
  }

  sources() {
    return this.sql.prepare('SELECT id,data FROM sources').all()
      .map(row=>({id:String(row.id),data:JSON.parse(String(row.data))}))
  }

  saveSources(id:string, sources:Partial<Song>) {
    this.sql.prepare('INSERT OR REPLACE INTO sources VALUES (?,?)').run(id,JSON.stringify(sources))
  }

  popularity() {
    return this.sql.prepare("SELECT song,count(*) AS total FROM events WHERE action='start' GROUP BY song").all()
  }

  highScores(song?:string) {
    return this.sql.prepare('SELECT song,player,name,points FROM high_scores ' +
      (song ? 'WHERE song=? ' : '') + 'ORDER BY song,points DESC,rowid')
      .all(...(song ? [song] : [])) as SavedScore[]
  }

  pendingScore(song:string,player:Uint8Array) {
    const row = this.sql.prepare('SELECT name,points FROM score_queue WHERE song=? AND player=?').get(song,player)
    return row ? {name:String(row.name),points:Number(row.points)} : null
  }

  submitScore(song:string, player:Uint8Array, name:string, points:number) {
    return this.transaction(()=>{
      if (this.sql.prepare('SELECT 1 FROM high_scores WHERE song=? AND player=? AND points>=?')
        .get(song,player,points)) return 'lower'
      const previous = this.pendingScore(song,player)
      if (previous && previous.points>points) return 'lower'
      if (previous?.points===points && previous.name===name) return 'queued'
      const known = this.sql.prepare('SELECT 1 FROM high_scores WHERE name=? LIMIT 1').get(name)
      if (!known && !previous && this.queueSize()>=maxEntries) return 'full'
      // Replacements get fresh IDs. For known names this row is never visible outside the transaction.
      this.sql.prepare('INSERT OR REPLACE INTO score_queue(song,player,name,points) VALUES (?,?,?,?)')
        .run(song,player,name,points)
      if (!known) return 'queued'
      this.publishName(name)
      return 'published'
    })
  }

  private publishName(name:string) {
    this.sql.prepare(`INSERT INTO high_scores(song,player,name,points)
      SELECT song,player,name,points FROM score_queue WHERE name=?
      ON CONFLICT(song,player) DO UPDATE SET name=excluded.name,points=excluded.points
      WHERE excluded.points>high_scores.points`).run(name)
    this.sql.prepare('DELETE FROM score_queue WHERE name=?').run(name)
  }

  moderateScore(id:number, approve:boolean) {
    return this.transaction(()=>{
      if (!approve) return this.sql.prepare('DELETE FROM score_queue WHERE id=?').run(id).changes>0
      const row = this.sql.prepare('SELECT name FROM score_queue WHERE id=?').get(id)
      if (!row) return false
      this.publishName(String(row.name))
      return true
    })
  }

  queueSize() {
    return Number(this.sql.prepare('SELECT count(*) AS total FROM score_queue').get()!.total)
  }

  claimDigest(day:string) {
    return this.sql.prepare(`INSERT INTO score_digest(id,day) VALUES(1,?)
      ON CONFLICT(id) DO UPDATE SET day=excluded.day WHERE score_digest.day<excluded.day`).run(day).changes>0
  }

  retryDigest(day:string) {
    this.sql.prepare('DELETE FROM score_digest WHERE day=?').run(day)
  }

  completedDance(song:string, session:string, points:number) {
    const [end,start] = this.sql.prepare(`SELECT action,unixepoch(created) AS time FROM events
      WHERE song=? AND session=? ORDER BY rowid DESC LIMIT 2`).all(song,session)
    // At most 100 points per half-second. Allow for buffering of the start event.
    return end?.action==='finish' && start?.action==='start' &&
      points <= (Number(end.time)-Number(start.time)+5)*200
  }

  event(id:string, session:string, action:string) {
    const result = this.sql.prepare('INSERT INTO events(song,session,action) VALUES (?,?,?)').run(id,session,action)
    if (Number(result.lastInsertRowid) % 1000 === 0) {
      this.sql.exec('DELETE FROM events WHERE rowid <= (SELECT rowid FROM events ORDER BY rowid DESC LIMIT 1 OFFSET 100000)')
    }
  }

  private expireAdmins(now:number) {
    this.sql.prepare('DELETE FROM admin_sessions WHERE expires<=? OR last_seen<=?').run(now,now-adminIdle)
  }

  login(previous:string, id:string) {
    const now = Date.now()
    this.expireAdmins(now)
    this.logout(previous)
    this.sql.prepare('INSERT INTO admin_sessions VALUES (?,?,?)').run(id,now+adminLifetime,now)
  }

  authorizeAdmin(id:string) {
    const now = Date.now()
    return this.sql.prepare('UPDATE admin_sessions SET last_seen=? WHERE id=? AND expires>? AND last_seen>?')
      .run(now,id,now,now-adminIdle).changes>0
  }

  logout(id:string) { this.sql.prepare('DELETE FROM admin_sessions WHERE id=?').run(id) }

  submit(session:string, song:Song, track?:Track) {
    const db = this.sql
    if (db.prepare("SELECT 1 FROM submissions WHERE json_extract(song,'$.submissionId')=?").get(song.submissionId!))
      return 'duplicate'
    const metadata = JSON.stringify(song)
    const motion = track ? JSON.stringify({fps:track.fps,frames:track.frames,extras:track.extras}) : null
    const usage = db.prepare(`SELECT count(*) FILTER (WHERE status!='rejected') AS entries,
      coalesce(sum(octet_length(song) + coalesce(octet_length(track),0)),0) AS bytes
      FROM submissions`).get()!
    if (Number(usage.entries)>=maxEntries || Number(usage.bytes)+Buffer.byteLength(metadata)+Buffer.byteLength(motion || '')>submissionBudget)
      return 'full'
    db.prepare('INSERT INTO submissions(session,song,track) VALUES (?,?,?)').run(session,metadata,motion)
    return 'created'
  }

  submission(id:number) {
    const row = this.sql.prepare('SELECT song,track FROM submissions WHERE id=?').get(id)
    return row && {song:JSON.parse(String(row.song)),track:JSON.parse(String(row.track))}
  }

  setStatus(id:number, status:string) {
    const db = this.sql
    if (status!=='rejected' && db.prepare(`SELECT id FROM submissions WHERE id=? AND status='rejected'
      AND (SELECT count(*) FROM submissions WHERE status!='rejected')>=?`).get(id,maxEntries)) return false
    db.prepare("UPDATE submissions SET status=?, track=CASE WHEN ?='rejected' THEN NULL ELSE track END WHERE id=?")
      .run(status,status,id)
    if (status==='rejected') {
      db.prepare("DELETE FROM submissions WHERE status='rejected' AND id NOT IN (SELECT id FROM submissions WHERE status='rejected' ORDER BY id DESC LIMIT ?)").run(maxEntries)
    }
    return true
  }

  support(email:string, message:string) {
    if (Number(this.sql.prepare('SELECT count(*) AS total FROM support').get()!.total)>=maxEntries) return false
    this.sql.prepare('INSERT INTO support(email,message) VALUES (?,?)').run(email,message)
    return true
  }

  deleteMessage(id:number) { this.sql.prepare('DELETE FROM support WHERE id=?').run(id) }

  review() {
    const rows = this.sql.prepare("SELECT id,song,status,created,track IS NOT NULL AS processed FROM submissions ORDER BY status='rejected',id DESC LIMIT 1000").all()
    const stats = this.sql.prepare("SELECT song, sum(action='start') starts, sum(action='finish') finishes, sum(action='preview') previews, count(distinct session) visitors FROM events GROUP BY song ORDER BY starts DESC LIMIT 100").all()
    const messages = this.sql.prepare('SELECT id,created,email,message FROM support ORDER BY id DESC').all()
    const scores = this.sql.prepare('SELECT id,song,name,points,created FROM score_queue ORDER BY id').all()
    return {rows:rows.map(row=>({...row,song:JSON.parse(String(row.song))})),stats,messages,scores}
  }
}
