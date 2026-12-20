import express from 'express'
import { createApi } from './api.ts'
import { serveSite } from './site.ts'
import { cacheStatic } from './video.ts'

const app = createApi('dist')
serveSite(app)
app.use('/assets', express.static('dist/assets', {maxAge:'1y', immutable:true}))
app.use(express.static('dist', {setHeaders:cacheStatic}))
app.use('/local', express.static('local', {index:false}))
app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1')
