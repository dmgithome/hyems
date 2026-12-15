// --------------------------------------------
// 中国法定节假日与调休安排（前后端共用）
// 依据国务院办公厅正式通知：
// - 2026 年：国办发明电〔2025〕7 号
// - 2027 年：国办发明电〔2026〕10 号
// --------------------------------------------

export interface StatutoryHolidayDay {
  date: string;
  is_workday: boolean;
  remark: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 展开闭区间 [startDate, endDate] 为每日记录 */
function rangeDays(startDate: string, endDate: string, is_workday: boolean, remark: string): StatutoryHolidayDay[] {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const out: StatutoryHolidayDay[] = [];
  let cur = Date.UTC(sy, sm - 1, sd);
  const end = Date.UTC(ey, em - 1, ed);
  while (cur <= end) {
    const d = new Date(cur);
    out.push({
      date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
      is_workday,
      remark,
    });
    cur += 86_400_000;
  }
  return out;
}

const day = (date: string, is_workday: boolean, remark: string): StatutoryHolidayDay => ({
  date,
  is_workday,
  remark,
});

/** 按年份索引的中国法定节假日与调休补班日 */
export const CHINA_STATUTORY_HOLIDAYS: Record<number, StatutoryHolidayDay[]> = {
  // 2026 年（国办发明电〔2025〕7 号）
  2026: [
    // 元旦：1月1日（周四）至3日（周六）放假调休，共3天；1月4日（周日）上班
    ...rangeDays('2026-01-01', '2026-01-03', false, '元旦'),
    day('2026-01-04', true, '元旦调休'),
    // 春节：2月15日（周日）至23日（周一）放假调休，共9天；2月14日（周六）、2月28日（周六）上班
    day('2026-02-14', true, '春节调休'),
    ...rangeDays('2026-02-15', '2026-02-23', false, '春节'),
    day('2026-02-28', true, '春节调休'),
    // 清明节：4月4日（周六）至6日（周一）放假，共3天
    ...rangeDays('2026-04-04', '2026-04-06', false, '清明节'),
    // 劳动节：5月1日（周五）至5日（周二）放假调休，共5天；5月9日（周六）上班
    ...rangeDays('2026-05-01', '2026-05-05', false, '劳动节'),
    day('2026-05-09', true, '劳动节调休'),
    // 端午节：6月19日（周五）至21日（周日）放假，共3天
    ...rangeDays('2026-06-19', '2026-06-21', false, '端午节'),
    // 国庆调休提前至9月20日（周日）上班
    day('2026-09-20', true, '国庆调休'),
    // 中秋节：9月25日（周五）至27日（周日）放假，共3天
    ...rangeDays('2026-09-25', '2026-09-27', false, '中秋节'),
    // 国庆节：10月1日（周四）至7日（周三）放假调休，共7天；10月10日（周六）上班
    ...rangeDays('2026-10-01', '2026-10-07', false, '国庆节'),
    day('2026-10-10', true, '国庆调休'),
  ],

  // 2027 年（国办发明电〔2026〕10 号）
  2027: [
    // 元旦：1月1日（周五）至3日（周日）放假，共3天，不调休
    ...rangeDays('2027-01-01', '2027-01-03', false, '元旦'),
    // 春节：2月5日（周五）至13日（周六）放假调休，共9天；1月31日（周日）、2月14日（周日）上班
    day('2027-01-31', true, '春节调休'),
    ...rangeDays('2027-02-05', '2027-02-13', false, '春节'),
    day('2027-02-14', true, '春节调休'),
    // 清明节：4月3日（周六）至5日（周一）放假，共3天
    ...rangeDays('2027-04-03', '2027-04-05', false, '清明节'),
    // 劳动节：5月1日（周六）至5日（周三）放假调休，共5天；5月8日（周六）上班
    ...rangeDays('2027-05-01', '2027-05-05', false, '劳动节'),
    day('2027-05-08', true, '劳动节调休'),
    // 端午节：6月9日（周三）放假，共1天，不调休
    day('2027-06-09', false, '端午节'),
    // 中秋节：9月15日（周三）放假，共1天，不调休
    day('2027-09-15', false, '中秋节'),
    // 国庆节：10月1日（周五）至7日（周四）放假调休，共7天；9月26日（周日）、10月9日（周六）上班
    day('2027-09-26', true, '国庆调休'),
    ...rangeDays('2027-10-01', '2027-10-07', false, '国庆节'),
    day('2027-10-09', true, '国庆调休'),
  ],
};

export const CHINA_HOLIDAY_YEARS = Object.keys(CHINA_STATUTORY_HOLIDAYS).map(Number).sort((a, b) => a - b);

export function chinaHolidaysForYear(year: number): StatutoryHolidayDay[] {
  return CHINA_STATUTORY_HOLIDAYS[year] ? [...CHINA_STATUTORY_HOLIDAYS[year]] : [];
}
