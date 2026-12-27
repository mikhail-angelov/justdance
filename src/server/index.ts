import { createServer } from 'node:http'
import { createApp } from './app.ts'
import { phoneRelay } from './phone.ts'

const {app,close} = createApp(process.env)
const server = createServer({headersTimeout:10000,requestTimeout:35000,connectionsCheckingInterval:5000},app)
if (process.env.NODE_ENV==='production') {
  const origins = [process.env.SITE_DOMAIN,process.env.EN_DOMAIN].flatMap(d=>d ? ['https://'+d.toLowerCase()] : [])
  phoneRelay()(server,origin=>origins.includes(origin) ? {phoneOrigin:origin} : undefined,true)
}
server.listen(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1')
server.on('close',close)
