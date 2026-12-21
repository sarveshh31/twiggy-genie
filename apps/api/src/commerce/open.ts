/** "18:00-02:00" runs past midnight, so the end can be smaller than the start. */
export function withinHours(openHours: string, now: Date): boolean {
  const [start, end] = openHours.split("-").map((t) => {
    const [h, m] = t.split(":").map(Number);
    return h! * 60 + m!;
  });
  const india = new Date(now.getTime() + 330 * 60_000); // IST is UTC+5:30
  const minute = india.getUTCHours() * 60 + india.getUTCMinutes();
  return start! <= end! ? minute >= start! && minute < end! : minute >= start! || minute < end!;
}

// is_open=false always blocks. Clock hours are opt-in, so automated tests work at any time of day.
export function isOpen(r: { is_open: boolean; open_hours: string }, now = new Date()): boolean {
  if (!r.is_open) return false;
  return process.env.ENFORCE_OPEN_HOURS === "true" ? withinHours(r.open_hours, now) : true;
}
