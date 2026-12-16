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
function login() {
  content.innerHTML = '<form><label>Пароль<input required type="password" autocomplete="current-password"></label><output></output><button class="primary">Войти</button></form>'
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
  heading.textContent = 'Поддержка · '+count
  for (const item of messages) {
    const box = document.createElement('section')
    box.className = 'submission'
    const address = document.createElement('b')
    address.textContent = item.email
    const date = document.createElement('small')
    date.textContent = item.created+' UTC'
    const message = document.createElement('p')
    message.textContent = item.message
    box.append(address,date,message,button('Удалить',async()=>{
      if (!confirm('Удалить обращение и email без возможности восстановления?')) return
      try {
        await post('admin/support/delete',{id:item.id})
        box.remove()
        heading.textContent = 'Поддержка · '+(--count)
      } catch (error) { alert((error as Error).message) }
    }))
    list.append(box)
  }
  return list
}

async function review() {
  const response = await fetch('/api/admin/review')
  if (response.status === 401) return login()
  if (!response.ok) throw Error('Нет доступа к серверу')
  const {rows,stats,songs,messages}:{rows:Submission[],stats:Stat[],songs:Song[],messages:SupportMessage[]} = await response.json()
  content.innerHTML = '<h3>Заявки</h3>'
  content.prepend(inbox(messages))
  if (!rows.length) content.append('Новых заявок пока нет.')
  for (const row of rows) {
    const box = document.createElement('section')
    box.className = 'submission'
    const title = document.createElement('b')
    title.textContent = row.song.title
    const info = document.createElement('small')
    info.textContent = row.created+' UTC · '+(row.status==='new'?'Новая':row.status==='accepted'?'Принято':'Отклонено')
    box.append(title,info)
    for (const [label,url] of [
      ['YouTube',row.song.youtube && 'https://youtu.be/'+row.song.youtube],
      ['Rutube',rutubeLink(row.song)],
      ['Скачать JSON',row.processed && '/api/admin/file/'+row.id],
    ] as const) {
      if (!url) continue
      const a = document.createElement('a')
      a.href = url
      a.rel = 'noopener noreferrer'
      a.target = '_blank'
      a.textContent = label
      box.append(a)
    }
    for (const [status,text] of [['accepted','Принять'],['rejected','Отклонить'],['new','Вернуть']]) {
      if (row.status === status) continue
      box.append(button(text,async()=>{
        if (status==='rejected' && row.processed &&
          !confirm('Отклонить заявку и удалить файл движений? Вернуть можно будет только описание и ссылки.')) return
        await post('admin/status',{id:row.id,status})
        await review()
      }))
    }
    content.append(box)
  }
  content.insertAdjacentHTML('beforeend',`<details><summary>Источники и зеркала</summary>
    <form><select aria-label="Трек"></select><label>YouTube<input name="youtube" type="url"></label>
    <label>Начало на YouTube, сек.<input type="number" step="0.1" min="0" name="start" required></label>
    <label>Rutube<input name="rutube" type="url"></label>
    <label>Начало на Rutube, сек.<input type="number" step="0.1" min="0" name="rutubeStart" required></label>
    <output></output><button>Сохранить</button></form></details>
    <details id="stats"><summary>Статистика</summary><p>Запуски / завершения / просмотры / сессии</p></details>`)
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
      if (!data.youtube && !data.rutube) throw Error('Нужна хотя бы одна ссылка')
      if (data.rutubeKey && (data.rutubeKey!==song.rutubeKey || data.rutube!==song.rutube) &&
        !confirm('Все посетители каталога получат ссылку и ключ к приватному видео Rutube. Опубликовать?')) return
      await verifySources(form,{...data,title:song.title},song)
      await post('admin/sources',data)
      Object.assign(song,data)
      output.textContent = 'Сохранено'
      window.dispatchEvent(new Event('catalogchange'))
    } catch (e) {
      if ((e as Error).name !== 'AbortError') output.textContent = (e as Error).message
    } finally { submit.disabled = false }
  }
  for (const stat of stats) {
    const line = document.createElement('p')
    const name = songs.find(s=>s.id===stat.song)?.title || rows.find(r=>r.song.id===stat.song)?.song.title || stat.song
    line.textContent = name+' · '+[stat.starts,stat.finishes,stat.previews,stat.visitors].join(' / ')
    content.querySelector('#stats')!.append(line)
  }
  content.append(button('Выйти',async()=>{ await post('admin/logout',{}); panel.close() }))
}
document.querySelector<HTMLButtonElement>('#admin')!.onclick = () => {
  stopSample()
  content.textContent = 'Загрузка…'
  panel.showModal()
  review().catch(()=>{ content.textContent = 'Сервер недоступен' })
}
document.querySelectorAll<HTMLButtonElement>('.dismiss').forEach(b=>b.onclick=()=>b.closest('dialog')!.close())
