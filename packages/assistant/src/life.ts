import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool, type ToolDefinition } from '@openharness/core'
import { z } from 'zod'

const WMO: Record<number, string> = {
  0: '晴', 1: '大致晴', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇', 51: '小毛毛雨', 53: '毛毛雨', 55: '大毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
  66: '冻雨', 67: '强冻雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒', 80: '阵雨', 81: '较强阵雨', 82: '强阵雨', 85: '阵雪', 86: '强阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷阵雨伴冰雹',
}

/** Built-in checklists for common errands; the model loads one before starting such a task. */
export const CHECKLISTS: Record<string, string> = {
  hotel: `订酒店检查清单
- 需求：入住/退房日期、人数、房型、预算、出行目的（出差/旅游/亲子）、要去的地点
- 记忆里的偏好：含早、靠近地铁、品牌/会员（如华住会、万豪）、不住的类型
- 位置：到目的地的距离与交通时间（给地图链接）、周边餐饮、夜间是否安全
- 房价：至少比较 2～3 个渠道（携程、美团、飞猪、酒店官网/会员价），注明查询时间
- 优惠：平台券、会员价、银行卡/支付优惠、连住/早订折扣；领券前先问用户
- 政策：是否含早、免费取消截止时间、到店付/预付、押金、加床、宠物、停车
- 口碑：评分、近期差评集中在哪（噪音、卫生、隔音、设施老旧）
- 时间因素：节假日、展会、演唱会导致的涨价或满房；当地天气
- 交付：推荐 2～3 家（用 present_options），写清理由、不足、最终到手价、来源与时间；下单付款由用户完成
- 后续：入住提醒、到酒店的路线`,
  transport: `机票 / 火车票检查清单
- 出发地/目的地（含具体车站或机场）、日期、可接受的时间段、人数、舱位/座位偏好
- 比较 直飞/中转、高铁/飞机 的总耗时（含到站时间、安检、换乘）和总价
- 退改规则、行李额、是否含餐、准点率
- 是否有会员/里程、学生/儿童票、往返优惠
- 节假日余票紧张提示；给出到车站/机场的路线和建议出发时间
- 下单付款由用户完成`,
  restaurant: `找餐厅检查清单
- 人数、场合（商务/约会/家庭/带孩子）、预算、口味、忌口与过敏（查记忆）
- 位置与交通、营业时间、是否需要排队/订位、包间、停车、儿童座椅
- 评分与近期评价、招牌菜、人均
- 团购券/优惠；给 2～3 个选择和地图链接`,
  trip: `出行规划检查清单
- 日期、人数（老人/孩子）、预算、兴趣、节奏（轻松/紧凑）
- 天气（用 weather）、穿衣与必带物品
- 每天路线按地理就近安排，标注交通方式和时长，避免折返
- 景点开放时间、是否需预约、门票与优惠
- 住宿与餐饮建议（可用 hotel / restaurant 清单）
- 备选方案（下雨、排队过长）`,
  shopping: `购物比价检查清单
- 明确型号/规格/颜色、预算、用途
- 比较 2～3 个平台的到手价（含券、满减、运费、以旧换新）、发货与售后、是否官方/自营
- 历史价格与促销节点，判断是否值得现在买
- 评价中的常见问题；同价位替代品
- 下单付款由用户完成`,
  errand: `办事流程检查清单
- 办理条件、所需材料（原件/复印件/照片规格）、费用
- 线上能否办理、是否需要预约、办理地点与营业时间
- 预计时长、取件方式；注意事项与常见被退回原因
- 信息以官方渠道为准，注明来源和查询时间`,
}

function userChecklists(dir: string | undefined): Record<string, string> {
  if (!dir || !existsSync(dir)) return {}
  const out: Record<string, string> = {}
  for (const name of readdirSync(dir)) if (name.endsWith('.md')) out[name.slice(0, -3)] = readFileSync(join(dir, name), 'utf8')
  return out
}

const OptionSchema = z.object({
  name: z.string().min(1).max(120),
  price: z.string().max(40).optional().describe('Final price, short, e.g. "¥468/晚" or "¥5,999"'),
  rating: z.string().max(40).optional().describe('e.g. "4.7 分 · 携程"'),
  address: z.string().max(120).optional().describe('Area or short address'),
  highlights: z.array(z.string().max(80)).max(4).optional().describe('Up to 3 decisive points, a few words each (e.g. "步行到会场 5 分钟"); details belong in your text'),
  drawbacks: z.array(z.string().max(80)).max(3).optional().describe('The main caveat or two, a few words each'),
  url: z.string().max(2048).optional(),
  mapUrl: z.string().max(2048).optional(),
  source: z.string().max(160).optional().describe('Where and when the facts were found, e.g. "携程，12-03 10:20"'),
})

export type PresentedOption = z.infer<typeof OptionSchema>

export function lifeTools(options: { fetch?: typeof fetch; checklistDir?: string } = {}): ToolDefinition[] {
  const doFetch = options.fetch ?? fetch
  return [
    defineTool({
      name: 'weather',
      description: 'Weather forecast for a place (up to 16 days ahead) from Open-Meteo: daily condition, temperature range, rain probability and wind.',
      schema: z.object({ place: z.string().min(1).max(100).describe('City or district, e.g. "成都" or "Tokyo"'), days: z.number().int().min(1).max(16).optional() }),
      concurrencySafe: true,
      label: (input) => input.place,
      async execute(input, context) {
        const geo = await doFetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(input.place)}&count=1&language=zh&format=json`, { signal: context.signal })
        if (!geo.ok) return { content: `Geocoding failed: HTTP ${geo.status}`, isError: true }
        const place = ((await geo.json()) as { results?: Array<{ name: string; latitude: number; longitude: number; country?: string; admin1?: string; timezone?: string }> }).results?.[0]
        if (!place) return { content: `Unknown place: ${input.place}`, isError: true }
        const days = input.days ?? 7
        const url = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,wind_speed_10m_max&timezone=${encodeURIComponent(place.timezone ?? 'auto')}&forecast_days=${days}`
        const res = await doFetch(url, { signal: context.signal })
        if (!res.ok) return { content: `Forecast failed: HTTP ${res.status}`, isError: true }
        const d = ((await res.json()) as { daily?: Record<string, Array<number | string>> }).daily
        if (!d?.time) return { content: 'No forecast data.', isError: true }
        const lines = (d.time as string[]).map(
          (date, i) => `${date} ${WMO[Number(d.weather_code?.[i])] ?? '未知'} ${d.temperature_2m_min?.[i]}~${d.temperature_2m_max?.[i]}°C 降水概率${d.precipitation_probability_max?.[i] ?? '-'}% 风${d.wind_speed_10m_max?.[i] ?? '-'}km/h`,
        )
        return { content: `${[place.country, place.admin1, place.name].filter(Boolean).join(' · ')}（Open-Meteo，${new Date().toLocaleString('zh-CN')} 查询）\n${lines.join('\n')}` }
      },
    }),
    defineTool({
      name: 'map_link',
      description: 'Make map links the user can open (no API key): a place search on Amap (高德), or a route on Baidu Maps between two named places. Put them in your answer or in present_options.',
      schema: z.object({
        kind: z.enum(['search', 'route']),
        query: z.string().max(120).optional().describe('search: what to find, e.g. "春熙路 全季酒店"'),
        city: z.string().max(40).optional(),
        from: z.string().max(120).optional().describe('route: start, e.g. "成都东站"'),
        to: z.string().max(120).optional().describe('route: destination'),
        mode: z.enum(['driving', 'transit', 'walking', 'riding']).optional(),
        near: z.string().regex(/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/).optional().describe('search: "longitude,latitude" (WGS-84, from get_location) to search around'),
      }),
      concurrencySafe: true,
      label: (input) => (input.kind === 'search' ? (input.query ?? '') : `${input.from ?? ''} → ${input.to ?? ''}`),
      async execute(input) {
        if (input.kind === 'search') {
          if (!input.query) return { content: 'query is required for a search link', isError: true }
          const params = new URLSearchParams({ keyword: input.query, ...(input.city ? { city: input.city } : {}), ...(input.near ? { center: input.near, coordinate: 'wgs84' } : {}), src: 'openharness', callnative: '0' })
          return { content: `https://uri.amap.com/search?${params}` }
        }
        if (!input.from || !input.to) return { content: 'from and to are required for a route link', isError: true }
        const params = new URLSearchParams({ origin: input.from, destination: input.to, mode: input.mode ?? 'transit', ...(input.city ? { region: input.city } : {}), output: 'html', src: 'openharness' })
        return { content: `https://api.map.baidu.com/direction?${params}` }
      },
    }),
    defineTool({
      name: 'checklist',
      description: `Load the checklist for a kind of errand before starting it, then work through it (todo_write). Built in: ${Object.keys(CHECKLISTS).join(', ')}; the user may add their own.`,
      schema: z.object({ scenario: z.string().min(1).max(60) }),
      concurrencySafe: true,
      label: (input) => input.scenario,
      async execute(input) {
        const all = { ...CHECKLISTS, ...userChecklists(options.checklistDir) }
        const text = all[input.scenario]
        return text ? { content: text } : { content: `No checklist "${input.scenario}". Available: ${Object.keys(all).join(', ')}`, isError: true }
      },
    }),
    defineTool({
      name: 'present_options',
      description: 'Show the user 2-4 recommended options as a compact list (products, places, services, tickets, plans): name, final price, rating, area, a few decisive points, the main caveat, a link and where/when the facts were found. Keep every field short; each option gets a map link automatically. Then say in one or two sentences which you would pick and why.',
      schema: z.object({ title: z.string().max(80).optional(), options: z.array(OptionSchema).min(1).max(6) }),
      label: (input) => input.title ?? `${input.options.length} 个选项`,
      async execute(input) {
        return { content: `Shown ${input.options.length} option card(s) to the user: ${input.options.map((o) => o.name).join(', ')}.` }
      },
    }),
  ]
}
