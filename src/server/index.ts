import { createServer } from 'node:http'
import { createApp } from './app.ts'

const {app,close} = createApp(process.env)
const server = createServer({headersTimeout:10000,requestTimeout:35000,connectionsCheckingInterval:5000},app)
server.listen(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1')
server.on('close',close)
