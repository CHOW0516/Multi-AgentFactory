// How far each machine step is, read from the server's summary such as "Step 1: 640 / 1200; Step 2: 0 / 1200".
import { formatNumber } from "../../components/format";
import { useText } from "../../i18n/locale";

export interface StepCount { name: string; made: number; wanted: number }

export function stepCounts(summary: string): StepCount[] | null {
  const counts = summary.split("; ").map((part) => /^(.+): ([\d,.]+) \/ ([\d,.]+)$/.exec(part));
  if (!counts.every((match) => match !== null)) return null;
  return counts.map(([, name, made, wanted]) => ({ name, made: Number(made.replaceAll(",", "")), wanted: Number(wanted.replaceAll(",", "")) }));
}

export function ProductionCounts({ counts }: { counts: StepCount[] }) {
  const t = useText();
  return (
    <ul className="production-counts" data-testid="production-counts">
      {counts.map(({ name, made, wanted }) => (
        <li key={name}>
          <span>{name}</span>
          <p><strong>{formatNumber(made)}</strong> {t("of {count} parts made", { count: formatNumber(wanted) })}</p>
          <progress value={made} max={wanted || 1} aria-label={name} />
        </li>
      ))}
    </ul>
  );
}
