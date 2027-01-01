export const mealNames=['Breakfast','Lunch','Dinner','Snacks']
export const metrics={kcal:'Calories',protein:'Protein',soluble:'Soluble fiber',sat:'Saturated fat',fiber:'Total fiber',carbs:'Carbohydrates',fat:'Total fat'}
export const defaults={kcal:2000,protein:120,soluble:10,sat:13,fiber:28}
export const unit=k=>k==='kcal'?'kcal':'g'
export function localDay(d=new Date()){
 return [d.getFullYear(),('0'+(d.getMonth()+1)).slice(-2),('0'+d.getDate()).slice(-2)].join('-')
}
export const dateOf=d=>new Date(d+'T12:00:00')
export function shift(d,count){
 const date=dateOf(d)
 date.setDate(date.getDate()+count)
 return localDay(date)
}
export function totals(entries) {
 const out={missing:0,n:entries.length}
 for(const key of Object.keys(metrics)){
   out[key]=0
   for (const row of entries) {
     if (key==='soluble' && row.food[key]==null) {out.missing++;continue}
     out[key]+=row.food[key]*row.grams/row.food.grams
   }
 }
 return out
}
export function validate(record){
 const valid=(v,max)=> Number.isFinite(v)&&v>0&&v<=max
 if(!record||record.version!==1||!Array.isArray(record.entries)||!record.goals||!Object.keys(defaults).every(k=> valid(record.goals[k],100000)))return false
 const seen=new Set()
 return record.entries.every(({id,date,food:f,meal,grams,photoId})=>{
   if(typeof id!=='string'||!/^[\w-]{1,70}$/.test(id)||seen.has(id)) return false
   if(photoId!==undefined&&(typeof photoId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(photoId)))return false
   seen.add(id)
   return valid(grams,10000)&&mealNames.includes(meal)&&date===localDay(dateOf(date))&&f&&typeof f.name==='string'&&f.name.trim()&&f.name.length<=160&&valid(f.grams,10000)&&
   Object.keys(metrics).every(k=>(k==='soluble'&&f[k]===null)||(Number.isFinite(f[k])&&f[k]>=0&&f[k]<=100000))
 })
}
export function fmt(n, key){
 return n.toLocaleString('en-US',{maximumFractionDigits:key==='kcal'?0:1})
}
export function display(t,k) {
 if(k==='soluble'&&t.missing===t.n&&t.n>0)return '—'
 return fmt(t[k],k)+(k==='soluble'&&t.missing?'+':'')
}
