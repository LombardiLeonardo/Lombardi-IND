import { DAYS, type Day, type Tenant } from "./types.js";

const DAY_LABEL: Record<Day, string> = {
  mon: "Lunes", tue: "Martes", wed: "Miércoles", thu: "Jueves", fri: "Viernes", sat: "Sábado", sun: "Domingo",
};
const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Día de la semana y minutos desde medianoche en la zona horaria del comercio. */
export function localClock(timezone: string, now: number): { day: Day; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = get("weekday").toLowerCase().slice(0, 3) as Day;
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

export function isOpen(t: Pick<Tenant, "hours" | "timezone">, now = Date.now()): boolean {
  if (!t.hours) return true;
  const { day, minutes } = localClock(t.timezone, now);
  const today = t.hours[day] ?? [];
  if (today.some(([o, c]) => (toMin(c) > toMin(o) ? minutes >= toMin(o) && minutes < toMin(c) : minutes >= toMin(o)))) return true;
  // Franjas de ayer que cruzan la medianoche (ej. 20:00 a 02:00)
  const yesterday = t.hours[DAYS[(DAYS.indexOf(day) + 6) % 7]!] ?? [];
  return yesterday.some(([o, c]) => toMin(c) < toMin(o) && minutes < toMin(c));
}

export function scheduleText(t: Pick<Tenant, "hours">): string {
  if (!t.hours) return "";
  const order: Day[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  return order
    .map((d) => {
      const ranges = t.hours?.[d] ?? [];
      return `${DAY_LABEL[d]}: ${ranges.length ? ranges.map(([o, c]) => `${o} a ${c}`).join(" y ") : "cerrado"}`;
    })
    .join("\n");
}
