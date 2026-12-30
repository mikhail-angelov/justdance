import { read } from './library'

const detected = /\b(TV|AndroidTV|GoogleTV|SmartTV|TVBro|BRAVIA|MiTV|AFT\w+)\b/i.test(navigator.userAgent)
const tvApp = navigator.userAgent.endsWith(' AndroidTV MOVE')
export let remoteEnabled = read('move.tv',detected)
export let tvMode = tvApp || remoteEnabled

const controls = 'button:enabled, select:enabled, a[href], summary, input:enabled, textarea:enabled'
let lastChoice = ''

function focus(item: HTMLElement) {
  item.focus({preventScroll:true})
  item.scrollIntoView({block:'nearest',inline:'nearest'})
}

export function focusCatalog() {
  if (!remoteEnabled || document.querySelector('dialog[open], #home :focus:not(.library)')) return
  const cards = Array.from(document.querySelectorAll<HTMLElement>('#home [data-choice]'))
    .filter(card=>card.getClientRects().length)
  const previous = cards.find(card=>card.dataset.choice===lastChoice)
  focus(previous ?? cards[0] ?? document.querySelector<HTMLElement>('#fitness')!)
}

// Use the rendered rows so navigation follows the responsive grid at any TV resolution.
function move(root: HTMLElement, current: HTMLElement, key: string) {
  if (current.id==='phone-link' && key==='ArrowDown') {
    const first = root.querySelector<HTMLElement>('#songs .card')
    if (first) return focus(first)
  }
  const horizontal = key==='ArrowLeft' || key==='ArrowRight'
  const sign = key==='ArrowLeft' || key==='ArrowUp' ? -1 : 1
  const from = current.getBoundingClientRect()
  let best: HTMLElement | undefined
  let row: DOMRect | undefined
  let distance = Infinity
  for (const item of root.querySelectorAll<HTMLElement>(controls)) {
    if (item===current || item.matches('.tile > :not(.card)') || item.closest('[inert]')) continue
    const to = item.getBoundingClientRect()
    if (!to.width || !to.height) continue
    const dx = (to.left + to.right - from.left - from.right)/2
    const dy = (to.top + to.bottom - from.top - from.bottom)/2
    if (sign * (horizontal ? dx : dy) <= 0) continue
    const sameRow = to.top < from.bottom && from.top < to.bottom
    if (horizontal !== sameRow) continue
    if (row) {
      const overlaps = to.top < row.bottom && row.top < to.bottom
      if (overlaps ? Math.abs(dx) >= distance : sign * (to.top - row.top) > 0) continue
    }
    best = item
    row = to
    distance = Math.abs(dx)
  }
  if (best) focus(best)
}

export function setRemoteEnabled(enabled: boolean) {
  remoteEnabled = enabled
  tvMode = tvApp || enabled
  document.documentElement.classList.toggle('tv',tvMode)
  try { localStorage.setItem('move.tv',JSON.stringify(enabled)) } catch {}
}

export function setupRemote(togglePause: () => void, leave: () => void) {
  document.documentElement.classList.toggle('tv',tvMode)
  const phone = document.querySelector<HTMLElement>('#phone-link')!
  if (remoteEnabled && !phone.hidden) focus(phone)
  const exit = document.querySelector<HTMLDialogElement>('#tv-exit')!
  const [yes,no] = exit.querySelectorAll('button')
  no.onclick = ()=>exit.close()
  yes.onclick = ()=>{
    exit.close()
    if (history.length>1) history.back()
    else window.close()
  }
  function back() {
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    if (dialog) dialog.close()
    else if (document.querySelector<HTMLElement>('#home')!.hidden) leave()
    else exit.showModal()
  }
  document.querySelector('#modal')!.addEventListener('close',()=>{
    if (!document.querySelector<HTMLElement>('#home')!.hidden) focusCatalog()
  })
  window.addEventListener('keydown',e=>{
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    // Launch.java forwards Android Back even when remote navigation is disabled.
    if (!remoteEnabled && !(tvApp && e.key==='BrowserBack')) return
    const active = document.activeElement
    const editing = active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement && active.type!=='checkbox'
    if (editing && e.key!=='BrowserBack' && e.key!=='GoBack' && e.key!=='Escape') return
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')
    const root = dialog ?? document.querySelector<HTMLElement>('#break:not([hidden])')
      ?? document.querySelector<HTMLElement>('body > :is(main,section):not([hidden])')!
    if (e.key==='BrowserBack' || e.key==='GoBack' || e.key==='Backspace' || e.key==='Escape') {
      e.preventDefault()
      if (!e.repeat) back()
      return
    }
    const ok = e.key==='Enter' || e.key==='Select'
    if (!ok && !['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)) return
    const current = active instanceof HTMLElement && root.contains(active) && active.matches(controls) ? active : null
    if (ok && current instanceof HTMLSelectElement && !e.repeat) {
      if (!current.showPicker) return
      current.showPicker()
      e.preventDefault()
      return
    }
    e.preventDefault()
    if (ok && e.repeat) return
    if (!current) {
      if (root.id==='home') return focusCatalog()
      if (ok && !dialog) return togglePause()
      const first = root.querySelector<HTMLElement>('#pause:not([hidden]), #hold-rest, #setup-actions:not([hidden]) button:not([hidden])')
        ?? Array.from(root.querySelectorAll<HTMLElement>(controls)).find(item=>item.getClientRects().length)
      if (first) focus(first)
    } else if (ok) {
      if (current.dataset.choice) lastChoice = current.dataset.choice
      current.click()
    } else move(root,current,e.key)
  })
  document.documentElement.dataset.moveReady = 'true'
}
