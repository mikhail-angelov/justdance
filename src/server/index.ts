import express from 'express'
import { createApi } from './api.ts'

const app = createApi()
app.use('/assets', express.static('dist/assets', {maxAge:'1y', immutable:true}))
app.use(express.static('dist'))
app.use('/local', express.static('local', {index:false}))
app.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1')
