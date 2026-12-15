const canvas = document.querySelector<HTMLCanvasElement>('#sparks')!
const toggle = document.querySelector<HTMLButtonElement>('#fx')!
let audio: AudioContext | undefined
let animate: ((strong: boolean)=>void) | undefined
let last = -Infinity
let animation = 0

function sparkRenderer(gl: WebGLRenderingContext) {
  const program = gl.createProgram()!
  function shader(type:number, source:string) {
    const s = gl.createShader(type)!
    gl.shaderSource(s, source)
    gl.compileShader(s)
    gl.attachShader(program,s)
    gl.deleteShader(s)
  }
  shader(gl.VERTEX_SHADER, 'attribute vec2 p; void main(){gl_Position=vec4(p,0.,1.);}')
  shader(gl.FRAGMENT_SHADER,`
    precision mediump float;
    uniform vec2 size;
    uniform float t;
    uniform float gold;
    void main() {
      vec2 uv=gl_FragCoord.xy/size;
      vec2 q=vec2(uv.x*size.x/size.y,1.-uv.y);
      vec2 p=q-vec2(.13,.06);
      float a=atan(p.y,p.x);
      float d=length(p);
      float beams=pow(max(0.,cos(15.*a+.9*t)),8.);
      float ring=1.-smoothstep(.0,.043,abs(d-.43*t));
      float light=(.3+.7*beams)*max(0.,1.-d*2.)+.5*ring*beams;
      for(int i=0;i<18;i++) {
        float f=float(i);
        float b=f*2.399;
        vec2 v=p-vec2(cos(b),sin(b))*(.08+(.17+.16*fract(f*.618))*t);
        v.y-=.13*t*t;
        float star=min(abs(v.x),abs(v.y))*3.+length(v);
        light+=1.-smoothstep(.0,.025,star);
      }
      vec3 color=mix(vec3(.71,1.,.18),vec3(1.,.76,.11),gold);
      gl_FragColor=vec4(color,clamp(light,0.,1.)*(1.-t*t));
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW)
  const attr = gl.getAttribLocation(program,'p')
  gl.enableVertexAttribArray(attr)
  gl.vertexAttribPointer(attr,2,gl.FLOAT,false,0,0)
  const time = gl.getUniformLocation(program,'t')
  return (strong:boolean) => {
    canvas.hidden=false
    canvas.width=Math.min(1200,innerWidth)
    canvas.height=Math.round(canvas.width*innerHeight/innerWidth)
    gl.viewport(0,0,canvas.width,canvas.height)
    gl.uniform2f(gl.getUniformLocation(program,'size'),canvas.width,canvas.height)
    gl.uniform1f(gl.getUniformLocation(program,'gold'),strong ? 1:0)
    const start=performance.now()
    function frame() {
      const t=(performance.now()-start)/780
      if (t>=1) { canvas.hidden=true; return }
      gl.uniform1f(time,t)
      gl.drawArrays(gl.TRIANGLES,0,3)
      animation=requestAnimationFrame(frame)
    }
    frame()
  }
}

export function unlockSound() {
  if (toggle.getAttribute('aria-pressed')==='false' || !window.AudioContext) return
  audio ??= new AudioContext()
  void audio.resume()
}
toggle.onclick=()=>{
  const enabled=toggle.getAttribute('aria-pressed')!=='true'
  toggle.setAttribute('aria-pressed',String(enabled))
  if (enabled) unlockSound()
  else void audio?.suspend()
}
export function stopEffects() {
  cancelAnimationFrame(animation)
  canvas.hidden=true
  last=-Infinity
}
export function celebrate(strong:boolean) {
  if (performance.now()-last<1400) return
  last=performance.now()
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (!animate) {
      const gl=canvas.getContext('webgl',{alpha:true,premultipliedAlpha:false})
      if (gl) animate=sparkRenderer(gl)
    }
    animate?.(strong)
  }
  if (!audio || audio.state!=='running') return
  const ctx=audio
  const notes=strong ? [659,988,1318,1568] : [659,988]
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
