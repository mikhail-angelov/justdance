export const guides = {
  '/dance-for-two': {
    ru: {
      title:'Танцы на двоих с одной камерой',
      description:'Выберите песню и повторяйте движения за тренером на одном экране. У каждого игрока свой счёт, а в конце можно сравнить результаты.',
      steps:['Поставьте ноутбук так, чтобы оба видели экран.','Встаньте рядом, каждый на своей половине кадра.','Выберите песню и разрешите доступ к камере. До старта будет 10 секунд.'],
      play:'Выбрать танец для двоих',
    },
    en: {
      title:'Dance together with one webcam',
      description:'Pick a song and follow the coach on one screen. Each dancer gets a separate score, so you can compare results at the end.',
      steps:['Put your laptop where both of you can see it.','Stand side by side, one dancer on each half of the screen.','Choose a song and allow camera access. You have 10 seconds to get ready.'],
      play:'Pick a dance for two',
    },
  },
  '/fitness': {
    ru: {
      title:'Танцевальная тренировка дома',
      description:'Выберите от 5 до 30 минут. MOVE! соберёт подборку танцев и оставит по 15 секунд отдыха между треками. Можно включить и отдельную тренировку.',
      steps:['Освободите место для шагов в стороны.','Выберите длительность или одну программу.','Двигайтесь в своём темпе. Тренировку можно поставить на паузу.'],
      play:'Выбрать тренировку',
    },
    en: {
      title:'Dance workouts at home',
      description:'Choose 5 to 30 minutes. MOVE! builds a dance playlist with 15 seconds of rest between tracks. You can also pick a standalone workout.',
      steps:['Leave room to step to either side.','Choose a duration or pick a single workout.','Go at your own pace. You can pause whenever you like.'],
      play:'Choose a workout',
    },
  },
  '/morning-workout': {
    ru: {
      title:'Утренняя зарядка за 3 минуты',
      description:'Короткая разминка перед началом дня. Повторяйте движения за тренером. С камерой вы увидите очки и звёзды, а без неё сможете просто двигаться под музыку.',
      steps:['Поставьте экран перед собой и освободите руки.','Отойдите так, чтобы в кадре были видны плечи и локти.','Нажмите «Начать зарядку» и разрешите доступ к камере для подсчёта очков.'],
      play:'Начать зарядку',
    },
    en: {
      title:'A 3-minute morning workout',
      description:'Start the day with a short warm-up. Follow the coach and earn points and stars with your webcam, or simply move to the music without a camera.',
      steps:['Place your screen in front of you and keep your hands free.','Step back until your shoulders and elbows fit in the frame.','Select “Start workout” and allow camera access to score points.'],
      play:'Start workout',
    },
  },
} as const

export type GuidePath = keyof typeof guides

export function guideIntro(path:GuidePath, english:boolean) {
  const page = guides[path][english ? 'en' : 'ru']
  return `<section class="guide" data-guide="${path}" aria-labelledby="guide-title">
    <div>
      <h1 id="guide-title">${page.title}</h1>
      <p>${page.description}</p>
      <div class="guide-actions">
        <button class="primary" id="guide-play" disabled>${page.play}${path==='/morning-workout' ? '' : ' ↓'}</button>
        <button id="guide-watch" disabled>${english ? 'Try without camera' : 'Попробовать без камеры'}</button>
      </div>
    </div>
    <aside>
      <h2>${english ? 'Before you start' : 'Как начать'}</h2>
      <ol>${page.steps.map(step=>`<li>${step}</li>`).join('')}</ol>
      <p>${english ? 'Your camera video stays on your device.' : 'Видео с камеры остаётся на вашем устройстве.'}</p>
    </aside>
  </section>`
}
