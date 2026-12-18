function getBeijingDateParts(value: string | null | undefined) {
  if (!value) return null;

  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00+08:00` : value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(dateOnly
      ? {}
      : {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hourCycle: "h23" as const,
        }),
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return { dateOnly, part };
}

/** 将更新时间统一显示为北京时间文本；只有日期时不补出虚假的时间。 */
export function formatUpdatedAt(value: string | null | undefined): string {
  if (!value) return "尚未保存";
  const parsed = getBeijingDateParts(value);
  if (!parsed) return "时间未知";

  const formattedDate = `${parsed.part("year")}年${parsed.part("month")}月${parsed.part("day")}日`;
  return parsed.dateOnly
    ? formattedDate
    : `${formattedDate} ${parsed.part("hour")}:${parsed.part("minute")}:${parsed.part("second")}`;
}

/** 将日期格式化为北京时间点分日期（YYYY.MM.DD）；无法解析时返回空串。 */
export function formatBeijingDateDot(value: string | null | undefined): string {
  const parsed = getBeijingDateParts(value);
  if (!parsed) return "";
  return `${parsed.part("year")}.${parsed.part("month")}.${parsed.part("day")}`;
}
