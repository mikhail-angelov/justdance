import type {HighScore, Song, Standings} from '../types.ts'
import type {Database} from './database.ts'

const names = `Alina Anya Arina Alyona Alla Alisa Asya Angelina Anastasia Alexandra
Dasha Dina Diana Eva Elizaveta Galya Inna Ira Katya Karina
Kira Klava Kristina Ksyusha Lera Lena Liza Lyuba Marina Masha
Mila Mira Nadya Nastya Natasha Nina Olya Polina Rita Sveta
Sonya Tanya Ulyana Varya Vera Vika Yana Yulya Zhenya Zoya
Anton Andrey Artyom Arseniy Alexey Aleksandr Arkady Arthur Bogdan Boris
Danil Denis Dima Egor Fedya Filipp Gena Gleb Grisha Igor
Ilya Ivan Kirill Kolya Kostya Lev Leonid Maksim Matvey Misha
Nikita Nikolay Oleg Pasha Petya Roma Ruslan Sasha Sergey Slava
Stas Stepan Timur Tolya Vadim Valera Vanya Vlad Vova Yura`.split(/\s+/)

export function validName(name:string) {
  return /^[a-zа-яё0-9][a-zа-яё0-9 _-]{0,19}$/i.test(name)
}

export function flaggedName(name:string) {
  const plain = name.toLowerCase().replace(/[ _-]/g,'').replace(/ё/g,'е')
  return /(ху[яеий]|пизд|бля([дт]|$)|еба[нлт]|ебуч|сука|мудак|пид[оа]р|г[ао]ндон|fuck|shit|bitch|cunt|nigg[ae]|pizd|blyat|suka|khuy)/.test(plain)
}

// The same shuffled opponents on every device. Real entries replace the weakest first.
function opponents(song:Song, count:number) {
  let seed = 0
  for (const char of song.id) seed = Math.imul(seed,31) + char.charCodeAt(0)
  function random() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed / 2**32
  }
  const pool = names.slice()
  const peak = .81 - song.level * .035
  const max = Math.floor(song.duration * 2) * 100
  return Array.from({length:count}, (_,i)=>{
    const [name] = pool.splice(Math.floor(random()*pool.length),1)
    return {name, points:Math.round(max*(peak - (i+random())*.0045)), virtual:true}
  })
}

type Saved = ReturnType<Database['highScores']>[number]
export function board(song:Song, records:Saved[], players:(Buffer|null)[]) {
  const rows:HighScore[] = records.map(({name,points,player})=>{
    const slot = players.findIndex(key=>key?.equals(player))
    return slot < 0 ? {name,points} : {name,points,slot}
  })
  rows.push(...opponents(song,Math.max(0,100-rows.length)))
  rows.sort((a,b)=>b.points-a.points)
  const total = rows.length
  const top = Math.floor(total/10)
  const index = rows.findIndex(row=>row.slot!==undefined)
  const summary:Standings = {leader:rows[0], total, cutoff:rows[top-1].points+1,
    bestRank:index<0 ? undefined : index+1}
  return {rows,summary}
}
