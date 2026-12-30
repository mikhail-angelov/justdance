import type { Song } from '../types'
import { post, providerID, parseRutube, rutubeLink } from './library'
import { verifySources } from './sources'
import { stopSample } from './catalog'

const panel = document.querySelector<HTMLDialogElement>('#management')!
const content = document.querySelector<HTMLElement>('#admin-content')!
const button = (text: string, click: () => void) => {
  const b = document.createElement('button')
  b.textContent = text
  b.onclick = click
  return b
}
type Submission = { id:number, processed:boolean, song:Song, status:string, created:string }
type Stat = { song:string, starts:number, finishes:number, previews:number, visitors:number }
type SupportMessage = { id:number, created:string, email:string, message:string }
type PendingScore = { id:number, created:string, song:string, name:string, points:number, flagged:boolean }
function login() {
  content.innerHTML = `<form><label>${UI.password}<input required type="password" autocomplete="current-password"></label><output></output><button class="primary">${UI.login}</button></form>`
  const input = content.querySelector('input')!
  input.focus()
  content.querySelector('form')!.onsubmit = async e => {
    e.preventDefault()
    try {
      await post('admin/login',{password:input.value})
      await review()
    } catch (e) { content.querySelector('output')!.textContent = (e as Error).message }
  }
}

function inbox(messages: SupportMessage[]) {
  const list = document.createElement('details')
  const heading = document.createElement('summary')
  list.append(heading)
  let count = messages.length
  heading.textContent = UI.inbox+count
  for (const item of messages) {
    const box = document.createElement('section')
    box.className = 'submission'
    const address = document.createElement('b')
    address.textContent = item.email
    const date = document.createElement('small')
    date.textContent = item.created+' UTC'
    const message = document.createElement('p')
    message.textContent = item.message
    box.append(address,date,message,button(UI.delete,async()=>{
      if (!confirm(UI.deleteRequest)) return
      try {
        await post('admin/support/delete',{id:item.id})
        box.remove()
        heading.textContent = UI.inbox+(--count)
      } catch (error) { alert((error as Error).message) }
    }))
    list.append(box)
  }
  return list
}

function scoreQueue(scores:PendingScore[], songs:Song[]) {
  const list = document.createElement('details')
  const heading = document.createElement('summary')
  const count = scores.length
  const entries = new Map<PendingScore,HTMLElement>()
  heading.textContent = UI.scoreQueue+count
  list.open = count>0
  list.append(heading)
  for (const score of scores) {
    const box = document.createElement('section')
    entries.set(score,box)
    box.className = 'submission'
    const name = document.createElement('b')
    name.textContent = score.name+' · '+score.points.toLocaleString(UI.lang)+UI.pts
    const details = document.createElement('small')
    details.textContent = (songs.find(s=>s.id===score.song)?.title || score.song)+' · '+score.created+' UTC'
    box.append(name,details)
    if (score.flagged) {
      const flag = document.createElement('mark')
      flag.textContent = UI.scoreFlag
      box.append(flag)
    }
    for (const approve of [true,false]) {
      box.append(button(approve ? UI.approveScore : UI.reject,async()=>{
        box.inert = true
        try {
          await post('admin/scores',{id:score.id,approve})
          for (const [entry,row] of entries) {
            if (entry===score || (approve && entry.name===score.name)) {
              row.remove()
              entries.delete(entry)
            }
          }
          heading.textContent = UI.scoreQueue+entries.size
        } catch (error) {
          box.inert = false
          alert((error as Error).message)
        }
      }))
    }
    list.append(box)
  }
  return list
}

async function review() {
  const response = await fetch('/api/admin/review')
  if (response.status === 401) return login()
  if (!response.ok) throw Error(UI.noAccess)
  const {rows,stats,songs,messages,scores}:{
    rows:Submission[],stats:Stat[],songs:Song[],messages:SupportMessage[],scores:PendingScore[]
  } = await response.json()
  content.innerHTML = `<h3>${UI.submissions}</h3>`
  content.prepend(scoreQueue(scores,songs),inbox(messages))
  if (!rows.length) content.append(UI.noSubmissions)
  for (const row of rows) {
    const box = document.createElement('section')
    box.className = 'submission'
    const title = document.createElement('b')
    title.textContent = (row.song.fitness ? UI.fitness+' · ' : '') + row.song.title
    const info = document.createElement('small')
    info.textContent = row.created+' UTC · '+(row.status==='new'?UI.new:row.status==='accepted'?UI.accepted:UI.rejected)
    box.append(title,info)
    for (const [label,url] of [
      ['YouTube',row.song.youtube && 'https://youtu.be/'+row.song.youtube],
      ['Rutube',rutubeLink(row.song)],
      [UI.downloadJson,row.processed && '/api/admin/file/'+row.id],
    ] as const) {
      if (!url) continue
      const a = document.createElement('a')
      a.href = url
      a.rel = 'noopener noreferrer'
      a.target = '_blank'
      a.textContent = label
      box.append(a)
    }
    for (const [status,text] of [['accepted',UI.accept],['rejected',UI.reject],['new',UI.restore]]) {
      if (row.status === status) continue
      box.append(button(text,async()=>{
        if (status==='rejected' && row.processed &&
          !confirm(UI.rejectPrompt)) return
        await post('admin/status',{id:row.id,status})
        await review()
      }))
    }
    content.append(box)
  }
  content.insertAdjacentHTML('beforeend',`<details><summary>${UI.mirrors}</summary>
    <form><select aria-label="${UI.track}"></select><label>YouTube<input name="youtube" type="url"></label>
    <label>${UI.ytOffset}<input type="number" step="0.1" min="0" name="start" required></label>
    <label>Rutube<input name="rutube" type="url"></label>
    <label>${UI.ruOffset}<input type="number" step="0.1" min="0" name="rutubeStart" required></label>
    <output></output><button>${UI.save}</button></form></details>
    <details id="stats"><summary>${UI.stats}</summary><p>${UI.statsLabels}</p></details>`)
  const form = content.querySelector('form')!
  const select = form.querySelector('select')!
  const input = (key:string) => form.elements.namedItem(key) as HTMLInputElement
  const output = form.querySelector('output')!
  for (const song of songs) select.add(new Option(song.title,song.id))
  function fill() {
    const s = songs[select.selectedIndex]
    input('youtube').value = s.youtube ? 'https://youtu.be/'+s.youtube : ''
    input('rutube').value = rutubeLink(s)
    input('start').value = String(s.start)
    input('rutubeStart').value = String(s.rutubeStart ?? s.start)
    output.textContent = ''
  }
  select.onchange = fill
  fill()
  form.onsubmit = async e => {
    e.preventDefault()
    const submit = form.querySelector('button')!
    if (submit.disabled) return
    submit.disabled = true
    const song = songs[select.selectedIndex]
    try {
      const data = {id:select.value,youtube:providerID(input('youtube').value,'youtube'),
        ...parseRutube(input('rutube').value),start:input('start').valueAsNumber,
        rutubeStart:input('rutubeStart').valueAsNumber}
      if (!data.youtube && !data.rutube) throw Error(UI.oneLink)
      if (data.rutubeKey && (data.rutubeKey!==song.rutubeKey || data.rutube!==song.rutube) &&
        !confirm(UI.shareKey)) return
      await verifySources(form,{...data,title:song.title},song)
      await post('admin/sources',data)
      Object.assign(song,data)
      output.textContent = UI.saved
      window.dispatchEvent(new Event('catalogchange'))
    } catch (e) {
      if ((e as Error).name !== 'AbortError') output.textContent = (e as Error).message
    } finally { submit.disabled = false }
  }
  for (const stat of stats) {
    const line = document.createElement('p')
    const name = stat.song==='@personal' ? UI.mine : songs.find(s=>s.id===stat.song)?.title || rows.find(r=>r.song.id===stat.song)?.song.title || stat.song
    line.textContent = name+' · '+[stat.starts,stat.finishes,stat.previews,stat.visitors].join(' / ')
    content.querySelector('#stats')!.append(line)
  }
  content.append(button(UI.logout,async()=>{ await post('admin/logout',{}); panel.close() }))
}
const admin = document.querySelector<HTMLButtonElement>('#admin')!
admin.onclick = () => {
  stopSample()
  content.textContent = UI.loading
  panel.showModal()
  review().catch(()=>{ content.textContent = UI.offline })
}
if (location.hash==='#moderation') admin.click()
document.querySelectorAll<HTMLButtonElement>('.dismiss').forEach(b=>b.onclick=()=>b.closest('dialog')!.close())
