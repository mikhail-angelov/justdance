import { read } from './library'

const canvas = document.querySelector<HTMLCanvasElement>('#sparks')!
const toggle = document.querySelector<HTMLButtonElement>('#fx')!
let audio: AudioContext | undefined
type Burst = 'countdown' | 'hit' | 'perfect' | 'star' | 'result'
let animate: ReturnType<typeof sparkRenderer>
let last = -Infinity
let animation = 0
let delay = 0
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

function sparkRenderer(gl: WebGLRenderingContext) {
  const program = gl.createProgram()!
  function shader(type:number, source:string) {
    const s = gl.createShader(type)!
    gl.shaderSource(s, source)
    gl.compileShader(s)
    gl.attachShader(program,s)
    gl.deleteShader(s)
  }
  // One point sprite per particle. The vertex shader computes its whole trajectory.
  shader(gl.VERTEX_SHADER,`
    attribute float id;
    uniform vec2 size, origin;
    uniform float t, seed, spread, gold, finale;
    varying mediump float shape, spin, life;
    varying mediump vec3 tint;
    void main() {
      float r=fract(sin(id*37.1+seed)*4317.51);
      float v=fract(id*.618+seed);
      if (finale>.5) {
        // Ten stars orbit the score. Smaller points follow each one along its path.
        float trail=floor(id/10.);
        float lane=mod(id,10.);
        float a=lane*.62832+t*.62-trail*.028;
        float depth=.5+.5*sin(a);
        float pulse=sin(t*2.6+lane*1.7);
        vec2 orbit=vec2(.82,.81)+.024*pulse;
        if (trail>5.) {
          a=id*2.4-t*.23;
          orbit*=.96+.27*r;
        }
        vec2 path=vec2(cos(a),-sin(a));
        gl_Position=vec4(orbit*path*(1.+.32*(1.-path*path)),0.,1.);
        spin=a+.55*t+lane;
        shape=trail<.5 ? 3. : 2.;
        float width=trail<.5 ? .10+.05*depth+.011*pulse :
                    trail<=5. ? .058-.008*trail : .014+.042*v;
        gl_PointSize=max(1.,size.y*width);
        life=trail<.5 ? 1. : trail<=5. ? .82-.12*trail : .45+.42*sin(t*3.+id);
        tint=trail>5. && v<.4 ? vec3(.32,.93,1.) : mix(vec3(1.,.51,.05),vec3(1.,.94,.37),depth);
        return;
      }
      float angle=id*2.39996+seed;
      vec2 dir=vec2(cos(angle),sin(angle));
      float age=clamp((t-.12*v)*1.14,0.,1.);
      float travel=(1.-pow(1.-age,3.))*(.12+.78*r)*spread;
      vec2 pos=origin+dir*travel;
      pos.y+=age*age*(.12+.18*v);
      gl_Position=vec4(pos.x*2.-1.,1.-pos.y*2.,0.,1.);
      shape=mod(id,4.);
      spin=shape<.5 ? angle : angle+age*(v-.5)*12.;
      life=smoothstep(0.,.07,age)*(1.-smoothstep(.42,1.,age));
      float scale=clamp(min(size.x,size.y)/720.,.62,1.6);
      float width=shape<.5 ? 105.-80.*age : 12.+36.*v;
      gl_PointSize=max(1.,width*scale*(.48+.65*r)*(.5+.5*life));
      vec3 candy=v<.25 ? vec3(.33,.9,1.) : v<.5 ? vec3(1.,.2,.62) :
                 v<.75 ? vec3(.8,1.,.1) : vec3(1.,.86,.19);
      tint=mix(candy,mix(vec3(1.,.48,.04),vec3(1.,1.,.56),v),gold);
    }`)
  shader(gl.FRAGMENT_SHADER,`
    precision mediump float;
    varying float shape, spin, life;
    varying vec3 tint;
    void main() {
      vec2 p=gl_PointCoord*2.-1.;
      p=mat2(cos(spin),-sin(spin),sin(spin),cos(spin))*p;
      float d;
      if (shape<.5) {
        d=length(p*vec2(1.,8.-4.*p.x));
      } else if (shape<1.5) {
        d=max(abs(p.x)*1.3,abs(p.y)*(2.+abs(sin(spin))*3.));
      } else if (shape<2.5) {
        d=length(p)+4.*min(abs(p.x),abs(p.y));
      } else {
        float a=abs(mod(atan(p.x,-p.y)+.62832,1.25664)-.62832);
        d=length(p)*(cos(a)+2.05*sin(a));
      }
      float core=1.-smoothstep(.78,.96,d);
      float glow=max(0.,1.-length(p));
      vec3 color=mix(tint,vec3(1.),.86*(1.-smoothstep(.05,.7,d)));
      gl_FragColor=vec4(color,life*max(core,.55*glow*glow));
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) {
    console.warn(UI.glError,gl.getProgramInfoLog(program))
    return
  }
  gl.useProgram(program)
  gl.enable(gl.BLEND)
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  const particles = Float32Array.from({length:200},(_,i)=>i)
  gl.bufferData(gl.ARRAY_BUFFER,particles,gl.STATIC_DRAW)
  const attr = gl.getAttribLocation(program,'id')
  gl.enableVertexAttribArray(attr)
  gl.vertexAttribPointer(attr,1,gl.FLOAT,false,0,0)
  const time = gl.getUniformLocation(program,'t')
  return (kind:Burst,origins:number[][]) => {
    cancelAnimationFrame(animation)
    const count = kind==='countdown'
    const star = kind==='star'
    const result = kind==='result'
    const duration = result ? 1000 : count ? 800 : star ? 1300 : 740
    canvas.hidden=false
    const ratio = result ? Math.min(devicePixelRatio,2) : Math.min(1,1600/Math.max(innerWidth,innerHeight))
    canvas.width=Math.round(canvas.clientWidth*ratio)
    canvas.height=Math.round(canvas.clientHeight*ratio)
    gl.viewport(0,0,canvas.width,canvas.height)
    gl.uniform2f(gl.getUniformLocation(program,'size'),canvas.width,canvas.height)
    const origin=gl.getUniformLocation(program,'origin')
    gl.uniform1f(gl.getUniformLocation(program,'seed'),Math.random()*6.28)
    gl.uniform1f(gl.getUniformLocation(program,'spread'),count ? 1 : star ? 1.35 : .37)
    gl.uniform1f(gl.getUniformLocation(program,'gold'),star ? .92 : kind==='perfect' ? .6 : 0)
    gl.uniform1f(gl.getUniformLocation(program,'finale'),result ? 1 : 0)
    const start=performance.now()
    function frame() {
      const t=(performance.now()-start)/duration
      if ((!result && t>=1) || reducedMotion.matches) { canvas.hidden=true; return }
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.uniform1f(time,t)
      for (const [x,y] of origins) {
        gl.uniform2f(origin,x,y)
        gl.drawArrays(gl.POINTS,0,result ? 108 : count || star ? particles.length : 56)
      }
      animation=requestAnimationFrame(frame)
    }
    frame()
  }
}

function burst(kind:Burst,sources:HTMLElement[]) {
  if (reducedMotion.matches || document.documentElement.matches('.tv.phone-connected')) return
  if (!animate) {
    const gl=canvas.getContext('webgl',{alpha:true,antialias:false})
    if (gl) animate=sparkRenderer(gl)
  }
  animate?.(kind,sources.map(source=>{
    const rect=source.getBoundingClientRect()
    return [(rect.left+rect.width/2)/innerWidth,(rect.top+rect.height/2)/innerHeight]
  }))
}

export function countdownBurst(source:HTMLElement) {
  clearTimeout(delay)
  delay=window.setTimeout(()=>burst('countdown',[source]),610)
}

export function resultStars(panel:HTMLElement) {
  if (reducedMotion.matches) return
  // The modal is in the top layer, above the normal full-screen effects canvas.
  panel.prepend(canvas)
  panel.closest('dialog')!.addEventListener('close',()=>{
    stopEffects()
    document.body.append(canvas)
  },{once:true})
  burst('result',[panel])
}

export function unlockSound() {
  if (toggle.getAttribute('aria-checked')==='false' || !window.AudioContext) return
  audio ??= new AudioContext()
  void audio.resume()
}
toggle.setAttribute('aria-checked',String(read('move.rewardSound',true)))
toggle.onclick=()=>{
  const enabled=toggle.getAttribute('aria-checked')!=='true'
  toggle.setAttribute('aria-checked',String(enabled))
  try { localStorage.setItem('move.rewardSound',String(enabled)) } catch {}
  if (enabled) unlockSound()
  else void audio?.suspend()
}
export function stopEffects() {
  clearTimeout(delay)
  cancelAnimationFrame(animation)
  canvas.hidden=true
  last=-Infinity
}
export function celebrate(meters:HTMLElement[], strong:boolean, star:boolean) {
  if (!star && performance.now()-last<1400) return
  last=performance.now()
  const source=star ? meters[0].querySelector<HTMLElement>('.stars') : null
  burst(star ? 'star' : strong ? 'perfect' : 'hit',source ? [source] : meters)
  if (source && !reducedMotion.matches) {
    source.animate([
      {transform:'scale(1)'}, {transform:'scale(1.25) rotate(-4deg)',boxShadow:'0 0 1em #ffcd18'},
      {transform:'scale(1)'},
    ],{duration:570,easing:'ease-out'})
  }
  if (!audio || audio.state!=='running') return
  const ctx=audio
  const notes=star ? [523,659,784,1047,1318,1568] : strong ? [659,988,1318,1568] : [659,988]
  notes.forEach((hz,i)=>{
    const start=ctx.currentTime+i*.065
    const osc=ctx.createOscillator(), gain=ctx.createGain()
    osc.frequency.value=hz
    gain.gain.setValueAtTime(0,start)
    gain.gain.linearRampToValueAtTime(.047,start+.009)
    gain.gain.exponentialRampToValueAtTime(.0001,start+.36)
    osc.connect(gain).connect(ctx.destination)
    osc.start(start)
    osc.stop(start+.4)
  })
}
