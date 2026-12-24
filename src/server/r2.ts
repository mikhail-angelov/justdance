import { createHash, createHmac } from 'node:crypto'

const lifetime = 5 * 24 * 3600
const hmac = (key:string | Buffer,data:string) => createHmac('sha256',key).update(data).digest()

// R2 SigV4 query authentication for GET only. All paths below use URL-safe object names.
// https://developers.cloudflare.com/r2/api/s3/presigned-urls/
function presign(target:URL, accessKey:string, secret:string, now:number) {
  const timestamp = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g,'')
  const day = timestamp.slice(0,8)
  const scope = day+'/auto/s3/aws4_request'
  const query = target.searchParams
  query.set('X-Amz-Algorithm','AWS4-HMAC-SHA256')
  query.set('X-Amz-Credential',accessKey+'/'+scope)
  query.set('X-Amz-Date',timestamp)
  query.set('X-Amz-Expires',String(lifetime))
  query.set('X-Amz-SignedHeaders','host')
  query.sort()
  const request = ['GET',target.pathname,query.toString(),'host:'+target.host+'\n','host','UNSIGNED-PAYLOAD'].join('\n')
  const hash = createHash('sha256').update(request).digest('hex')
  let key = hmac('AWS4'+secret,day)
  for (const part of ['auto','s3','aws4_request']) key = hmac(key,part)
  query.set('X-Amz-Signature',hmac(key,['AWS4-HMAC-SHA256',timestamp,scope,hash].join('\n')).toString('hex'))
  return target.href
}

export class R2 {
  readonly origin: string
  private readonly restKey?: string
  private readonly now: ()=>number
  private readonly sign?: (key:string,now:number)=>string
  private readonly links = new Map<string,{url:string,refreshAt:number}>()

  constructor(env:NodeJS.ProcessEnv, now=Date.now) {
    this.now = now
    this.origin = env.R2_PUBLIC_URL?.replace(/\/+$/,'') || ''
    const key = env.FITNESS_REST_KEY?.trim()
    if (key) {
      const parts = key.split('/')
      if (parts.some(part=>!part || part==='.' || part==='..')) throw Error('Invalid FITNESS_REST_KEY')
      this.restKey = parts.map(encodeURIComponent).join('/')
    }
    const {R2_ACCOUNT_ID:account,R2_BUCKET:bucket,R2_ACCESS_KEY_ID:id,R2_SECRET_ACCESS_KEY:secret} = env
    if (account && bucket && id && secret) {
      const prefix = `https://${account}.r2.cloudflarestorage.com/${bucket}/`
      this.sign = (key,time)=>presign(new URL(prefix+key),id,secret,time)
    }
  }

  restVideo(publicOnly: boolean) {
    if (!this.restKey) return
    const signed = publicOnly ? undefined : this.signGet(this.restKey)
    return signed ?? (this.origin ? this.origin+'/'+this.restKey : undefined)
  }

  signVideo(video:string) {
    const prefix = this.origin+'/videos/'
    if (!this.origin || !video.startsWith(prefix)) return
    const match = /^([\w-]+-([a-f0-9]{32})\.mp4)\?v=\d+-\2$/.exec(video.slice(prefix.length))
    if (match) return this.signGet('videos/'+match[1])
  }

  signHls(master:string) {
    if (!this.sign || !this.origin || !master.startsWith(this.origin+'/')) return
    const key = master.slice(this.origin.length+1)
    const folder = /^(hls\/[\w-]+\/[a-f0-9]{24}\/)master\.m3u8$/.exec(key)?.[1]
    if (!folder) return
    const files = ['master.m3u8', ...[360,480,720].flatMap(h=>[h+'p.m3u8', h+'p.ts'])]
    return Object.fromEntries(files.map(name=>[name,this.signGet(folder+name)]))
  }

  signAsset(name:string) {
    if (/^[a-f0-9]{64}\.(jpg|bin)$/.test(name)) return this.signGet('assets/'+name)
  }

  private signGet(key:string) {
    if (!this.sign) return
    const now = this.now()
    const cached = this.links.get(key)
    if (cached && cached.refreshAt>now) return cached.url
    for (const [file,entry] of this.links) if (entry.refreshAt<=now) this.links.delete(file)
    const url = this.sign(key,now)
    this.links.set(key,{url,refreshAt:now+(lifetime-3600)*1000})
    return url
  }
}
