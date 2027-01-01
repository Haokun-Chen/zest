import {localDay} from './data.js'
// Input dates are already local calendar dates. Use UTC arithmetic on the parts
// so a daylight saving transition never adds or skips a day in a chart.
const meals = ['Breakfast', 'Lunch', 'Dinner', 'Snacks']
const labels = {
  kcal: 'Calories', protein: 'Protein', soluble: 'Soluble fiber', sat: 'Saturated fat',
  fiber: 'Total fiber', carbs: 'Carbohydrates', fat: 'Total fat'
}
const keys = Object.keys(labels)
const scales = ['Day', 'Week', 'Month']
const dateOf = str => new Date(str + 'T12:00:00Z')
const iso = date => date.toISOString().slice(0, 10)
function shift(str, days) {
  const date = dateOf(str)
  date.setUTCDate(date.getUTCDate() + days)
  return iso(date)
}
function move(str, scale, offset) {
  if (scale !== 'Month') return shift(str, offset * (scale === 'Week' ? 7 : 1))
  const date = dateOf(str)
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset + 1, 0))
  end.setUTCDate(Math.min(end.getUTCDate(), date.getUTCDate()))
  return iso(end)
}
function range(str, scale) {
  const date = dateOf(str)
  if (scale === 'Day') return [str]
  const month = scale === 'Month'
  const start = month ? str.slice(0, 8) + '01' : shift(str, -(date.getUTCDay() + 6) % 7)
  const length = month ? dateOf(shift(move(start, scale, 1), -1)).getUTCDate() : 7
  return Array.from({length}, (_, i) => shift(start, i))
}
function fmt(date, options) {
  return dateOf(date).toLocaleDateString('en-US', {timeZone: 'UTC', ...options})
}
const shortDate = date => fmt(date, {weekday:'short', month:'short', day:'numeric'})
function rangeName(dates, scale) {
  const first = dates[0]
  if (scale === 'Day') return shortDate(first) + ', ' + first.slice(0, 4)
  if (scale === 'Month') return fmt(first, {month:'long', year:'numeric'})
  const last = dates[dates.length - 1]
  const sameMonth = first.slice(0, 7) === last.slice(0, 7)
  const sameYear = first.slice(0, 4) === last.slice(0, 4)
  const a = fmt(first, {month:'short', day:'numeric', year:sameYear ? undefined : 'numeric'})
  const b = fmt(last, {month:sameMonth ? undefined : 'short', day:'numeric', year:'numeric'})
  return a + ' – ' + b
}

const amount = (n, key) => n.toLocaleString('en-US', {maximumFractionDigits: key === 'kcal' ? 0 : 1})
const unit = key => key === 'kcal' ? 'kcal' : 'g'
function values() {
  return {sum:0, known:0, missing:0}
}
function aggregate(list) {
  return list.reduce((all, part) => {
    all.sum += part.sum
    all.known += part.known
    all.missing += part.missing
    return all
  }, values())
}
function indexDays(entries) {
  const days = new Map()
  for (const {date, meal, grams, food} of entries) {
    if (!days.has(date)) {
      days.set(date, Object.fromEntries(keys.map(k => [k, meals.map(values)])))
    }
    const row = days.get(date)
    const i = meals.indexOf(meal)
    if (i < 0) continue
    for (const key of keys) {
      const nutrient = row[key][i]
      if (food[key] == null) nutrient.missing++
      else {
        nutrient.known++
        nutrient.sum += food[key] * grams / food.grams
      }
    }
  }
  return days
}
function summarize(dates, days, key) {
  const bars = dates.map(date => {
    const parts = days.get(date)?.[key] || meals.map(values)
    return {date, parts, ...aggregate(parts)}
  })
  const total = aggregate(bars)
  // A day with only unknown values can't supply an average. On days with
  // partial information, show the known subtotal and mark it as incomplete.
  const measured = bars.filter(b => b.known).length
  const logged = bars.filter(b => b.known || b.missing).length
  return {bars, total, logged, measured, average:{...total, sum:measured ? total.sum / measured : 0}}
}
function quantity(item, key) {
  if (!item.known) return item.missing ? 'Unknown' : '—'
  const result = amount(item.sum, key)
  const display = result === '0' && item.sum > 0 ? (key === 'kcal' ? '<1' : '<0.1') : result
  return display + (item.missing ? '+' : '') + ' ' + unit(key)
}
function difference(summary, previous, key, scale) {
  const a = summary.average, b = previous.average
  if (!a.known || !b.known || a.missing || b.missing) return ''
  const delta = a.sum - b.sum
  const change = amount(Math.abs(delta), key)
  const sign = delta > 0 ? '+' : '−'
  return (change === '0' ? 'No change' : sign + change + ' ' + unit(key)) +
    ' vs. previous ' + scale.toLowerCase()
}
const arrow = (direction = 1) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none"
  stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="${direction === 1 ? 'M9 5l7 7-7 7' : 'M15 5l-7 7 7 7'}"/></svg>`
function nav(id, text, name, lastDay) {
  return `<div class="tr-nav">
    <button type="button" data-tr="${id}-prev" aria-label="Previous ${name}">${arrow(-1)}</button>
    <strong aria-live="polite">${text}</strong>
    <button type="button" data-tr="${id}-next" ${lastDay>=localDay()?'disabled':''} aria-label="Next ${name}">${arrow()}</button>
  </div>`
}
function chart(summary, scale, metric, goal, selected) {
  const {bars, logged, measured} = summary
  const peak = Math.max(goal || 0, ...bars.map(b => b.sum))
  const step = Math.pow(10, Math.floor(Math.log10(peak || 1)) - 1)
  const top = peak ? Math.ceil(peak * 1.15 / step / 4) * step * 4 : 1
  const tick = n => n.toLocaleString('en-US', {maximumFractionDigits: 2})
  const pct = n => 100 * n / top
  const ticks = [0, 1, 2, 3, 4].map(i =>
    `<div class="tr-tick" style="bottom:${25*i}%"><span>${peak || !i ? tick(top*i/4) : ''}</span></div>`
  ).join('')
  const marker = goal ? `<div class="tr-line" style="bottom:${pct(goal)}%"></div>` : ''
  const columns = bars.map((b, i) => {
    const date = shortDate(b.date)
    const day = dateOf(b.date).getUTCDate()
    const monthly = (day === 1 || day % 5 === 0) ? day : ''
    const label = scale === 'Month' ? monthly : scale === 'Day' ? date : date.slice(0, 3)
    const description = b.known || b.missing ? quantity(b, metric) : 'No meals logged'
    const parts = b.parts.map((p, j) => p.sum > 0
      ? `<span class="tr-color-${j}" style="height:${100 * p.sum / b.sum}%"></span>` : '').join('')
    const selectedDay = b.date === selected
    return `<button type="button" data-tr="bar-${i}" class="tr-bar" ${b.date>localDay()?'disabled':''}
        aria-label="${date}, ${description}" title="${date} · ${description}" aria-pressed="${selectedDay}">
      ${b.sum > 0 ? `<span class="tr-stack" style="height:${pct(b.sum)}%">${parts}</span>`
          : b.known ? '<span class="tr-zero"></span>' : ''}
      ${b.missing ? `<span class="tr-missing" style="bottom:${pct(b.sum)}%">${b.known ? '+' : '?'}</span>` : ''}
      <span class="tr-x">${label}</span></button>`
  }).join('')
  const empty = !logged ? `<div class="tr-empty"><strong>No meals logged this ${scale.toLowerCase()}</strong>
      <button type="button" data-tr="empty">Open diary ${arrow()}</button></div>`
    : !measured ? `<div class="tr-empty"><strong>${labels[metric]} amounts unknown</strong></div>` : ''
  return `<div class="tr-plot tr-${scale.toLowerCase()}" role="group" aria-label="${labels[metric]} by meal in ${unit(metric)}">
    ${ticks}<div class="tr-bars">${columns}</div>${marker}${empty}</div>
    <div class="tr-legend">${meals.map((name, i) => `<span><i class="tr-color-${i}"></i>${name}</span>`).join('')}</div>`
}

export function renderTrends(root, {entries, goals, day, openDiary}) {
  const days = indexDays(entries)
  let scale = 'Week', metric = 'kcal', selected = day
  function paint() {
    const focus = root.contains(document.activeElement) ? document.activeElement.dataset.tr : null
    const dates = range(selected, scale)
    const summary = summarize(dates, days, metric)
    const previous = summarize(range(move(selected, scale, -1), scale), days, metric)
    const current = summary.bars.find(b => b.date === selected)
    const goal = goals[metric]
    const daily = scale === 'Day'
    const heading = rangeName(dates, scale)
    const comparison = difference(summary, previous, metric, scale)
    const missing = summary.total.missing
    const unknown = summarize(dates, days, 'soluble').total.missing
    const periodStats = keys.map(key => {
      const stat = summarize(dates, days, key)
      return `<tr><th scope="row">${labels[key]}</th><td>${quantity(stat.total, key)}</td>
        ${daily ? '' : `<td>${quantity(stat.average, key)}</td>`}</tr>`
    }).join('')
    root.innerHTML = `<div class="tr-view">
      <div class="tr-heading">
        <h1>Trends</h1>
        <div class="tr-scales" role="group" aria-label="Time range">${scales.map(s =>
          `<button type="button" data-tr="${s}" aria-pressed="${s === scale}">${s}</button>`).join('')}</div>
      </div>
      <section class="tr-panel tr-chart" aria-label="Intake by meal">
        <div class="tr-controls">
          ${nav('range', heading, scale.toLowerCase(), dates.at(-1))}
          <label class="tr-select">
            <select data-tr="metric" aria-label="Chart nutrient">${keys.map(key =>
              `<option value="${key}" ${key === metric ? 'selected' : ''}>${labels[key]}</option>`).join('')}</select>
            ${arrow()}
          </label>
        </div>
        <div class="tr-summary">
          <div><span>${daily ? 'Daily total' : 'Daily average'}</span>
            <strong>${quantity(summary.average, metric)}</strong>
            ${comparison ? `<small>${comparison}</small>` : ''}</div>
          <div>${goal ? `<span class="tr-key">Daily ${metric === 'sat' ? 'limit' : 'goal'} · ${amount(goal, metric)} ${unit(metric)}</span>` : ''}
            <small>${daily ? `${current.known + current.missing} food${current.known + current.missing === 1 ? '' : 's'} logged` :
              `${summary.logged} of ${dates.length} days logged`}</small></div>
        </div>
        ${chart(summary, scale, metric, goal, selected)}
        ${missing ? `<p class="tr-note">${missing} ${missing === 1 ? 'entry has' : 'entries have'} no ${labels[metric].toLowerCase()} value. A + marks a partial total and ? means unknown.</p>` : ''}
      </section>
      <div class="tr-details">
        <section class="tr-panel tr-meals">
          <h2>${labels[metric]} by meal</h2>
          ${daily ? '' : nav('day', shortDate(selected), 'day', selected)}
          ${meals.map((name, i) => `<div class="tr-row"><span><i class="tr-color-${i}"></i>${name}</span>
            <b>${quantity(current.parts[i], metric)}</b></div>`).join('')}
          <div class="tr-row"><strong>Total</strong><strong>${quantity(current, metric)}</strong></div>
          <button type="button" class="tr-diary" data-tr="diary">Open diary ${arrow()}</button>
        </section>
        <section class="tr-panel tr-stats">
          <h2>${scale === 'Day' ? 'Daily' : scale === 'Week' ? 'Weekly' : 'Monthly'} nutrition</h2>
          <table aria-label="Nutrition for ${heading}"><thead><tr><th scope="col">Nutrient</th>
            <th scope="col">Total</th>${daily ? '' : '<th scope="col">Daily avg.</th>'}</tr></thead>
            <tbody>${periodStats}</tbody></table>
          ${!daily || unknown ? `<p class="tr-note">${daily ? '' : 'Averages include only logged days with known values. '}
            ${unknown ? `A + means a partial total. Soluble fiber is missing for ${unknown} ${unknown === 1 ? 'entry' : 'entries'}.` : ''}</p>` : ''}
        </section>
      </div></div>`

    const find = key => root.querySelector(`[data-tr="${key}"]`)
    root.querySelectorAll('button[data-tr]').forEach(btn => {
      btn.onclick = () => {
        const key = btn.dataset.tr
        if (key === 'diary' || key === 'empty') return openDiary(selected)
        if (scales.includes(key)) scale = key
        else if (key.startsWith('bar-')) selected = dates[Number(key.slice(4))]
        else selected = move(selected, key.startsWith('day-') ? 'Day' : scale, key.endsWith('next') ? 1 : -1)
        if(selected>localDay()) selected=localDay()
        paint()
      }
    })
    find('metric').onchange = e => {
      metric = e.target.value
      paint()
    }
    if (focus) find(focus)?.focus({preventScroll:true})
  }
  paint()
}
