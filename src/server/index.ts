import { createApp } from './app.ts'

const {app,close} = createApp(process.env)
const server = app.listen(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1')
server.on('close',close)
