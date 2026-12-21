import nodemailer from 'nodemailer'
import type {Database} from './database.ts'

export function startDigest(db:Database, env:NodeJS.ProcessEnv) {
  const {POST_SERVICE_URL:host, POST_USER:user, POST_PASS:pass, SMTP_FROM:from, ADMIN_EMAIL:to, SITE_DOMAIN:domain} = env
  if (!host || !user || !pass || !from || !to || !domain) {
    console.warn('Score digest disabled: configure POST_SERVICE_URL, POST_USER, POST_PASS, SMTP_FROM, ADMIN_EMAIL and SITE_DOMAIN')
    return
  }
  const port = Number(env.POST_PORT || 587)
  const transport = nodemailer.createTransport({
    host, port, secure:port===465, requireTLS:true, auth:{user,pass},
  })
  let closed = false
  async function check() {
    // Moscow time is UTC+3. Keep the claim in SQLite across restarts.
    const now = new Date(Date.now()+3*3600000)
    if (now.getUTCHours()<10) return
    const day = now.toISOString().slice(0,10)
    const count = db.queueSize()
    if (!count || !db.claimDigest(day)) return
    try {
      await transport.sendMail({
        from:{name:'MOVE!',address:from}, to,
        subject:'MOVE! · Рекорды на проверке · '+day,
        text:'Заявок на проверку в Зале славы — '+count+
          '.\n\nПроверьте псевдонимы и подтвердите или отклоните публикацию в админке.\nhttps://'+domain+'/#moderation',
      })
    } catch (error) {
      if (!closed) db.retryDigest(day)
      console.error('Score digest delivery failed', (error as NodeJS.ErrnoException).code)
    }
  }
  const run = () => check().catch(()=>console.error('Score digest queue unavailable'))
  void run()
  const timer = setInterval(run,15*60000)
  timer.unref()
  return ()=>{
    closed = true
    clearInterval(timer)
    transport.close()
  }
}
