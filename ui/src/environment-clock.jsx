import { useEffect, useMemo, useState } from "react";
import { activeInterfaceLanguage, useTranslation } from "./interface-language.mjs";

function clockText(formatter, now) {
  return formatter.formatToParts(now)
    .map(({ type, value }) => type === "dayPeriod" ? value.toUpperCase() : value)
    .join("");
}

export function EnvironmentClock({ timezone, clock12Hour = false, onFormat }) {
  const tr = useTranslation();
  const locale = activeInterfaceLanguage();
  const [now, setNow] = useState(Date.now);
  const clocks = useMemo(() => {
    if (!timezone) return null;
    try {
      const format = hourCycle => new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        weekday: "short",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle,
      });
      return { h12: format("h12"), h23: format("h23") };
    } catch { return null; }
  }, [locale, timezone]);

  useEffect(() => {
    let timer;
    const update = () => {
      clearTimeout(timer);
      const instant = Date.now();
      setNow(instant);
      timer = setTimeout(update, 60000 - instant % 60000);
    };
    update();
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  const label = clocks ? tr("当地时间（{0}）", timezone) : tr("当地时间：时区不可用");
  const current = clocks ? clockText(clock12Hour ? clocks.h12 : clocks.h23, now) : "--:--";
  const alternate = clocks ? clockText(clock12Hour ? clocks.h23 : clocks.h12, now) : "";
  const hint = [label, alternate, tr("时间显示格式")].filter(Boolean).join(" · ");
  return (
    <button type="button" className="status-clock" onClick={onFormat}
      aria-label={`${current} · ${hint}`} title={hint}>
      <time dateTime={new Date(now).toISOString()}>{current}</time>
    </button>
  );
}
