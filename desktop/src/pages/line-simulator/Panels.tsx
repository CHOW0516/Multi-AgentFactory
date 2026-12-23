// Right-hand panels: settings of the selected block or link, the job list, and the results.
import { useEffect, useState, type ReactNode } from "react";
import {
  MACHINE_TYPES, formatDuration, formatSimTime, machineTypeInfo,
  type DesignProblem, type LineBlock, type LineDesign, type LineJob, type SimulationResult,
} from "./engine";
import type { Selection } from "./LineCanvas";
import { makeJob, paletteLabel, removeBlock, updateBlock } from "./model";
import { useText } from "../../i18n/locale";
import { Select } from "../../components/Select";

/** Number input that lets the user type freely ("1.", "") and only reports valid numbers. */
function NumberInput({ id, value, onChange, min = 0, max, step = "any", integer = false }: {
  id: string; value: number; onChange: (value: number) => void; min?: number; max?: number; step?: string; integer?: boolean;
}) {
  const [text, setText] = useState(String(value));
  // Follow outside changes (another block selected, type changed) without fighting the user's typing.
  useEffect(() => { if (Number(text) !== value) setText(String(value)); }, [value]);
  return (
    <input id={id} type="number" inputMode="decimal" min={min} max={max} step={step} value={text}
      onChange={(event) => {
        setText(event.target.value);
        const parsed = Number(event.target.value);
        if (event.target.value.trim() === "" || !Number.isFinite(parsed)) return;
        let next = Math.max(min, parsed);
        if (max !== undefined) next = Math.min(max, next);
        onChange(integer ? Math.round(next) : next);
      }} onBlur={() => setText(String(value))} />
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <div className="field"><label htmlFor={id}>{label}</label>{children}</div>;
}

export function SettingsPanel({ design, selection, onChange, onSelect, problems }: {
  design: LineDesign; selection: Selection; onChange: (design: LineDesign) => void;
  onSelect: (selection: Selection) => void; problems: DesignProblem[];
}) {
  const t = useText();
  if (selection?.kind === "link") {
    const link = design.links.find((item) => item.id === selection.id);
    if (!link) return null;
    const name = (blockId: string) => design.blocks.find((block) => block.id === blockId)?.name ?? "?";
    return (
      <div className="stack">
        <p>{t("Link from")} <strong>{name(link.from)}</strong> {t("to")} <strong>{name(link.to)}</strong>.</p>
        <button type="button" className="button button-danger" onClick={() => {
          onChange({ ...design, links: design.links.filter((item) => item.id !== link.id) });
          onSelect(null);
        }}>{t("Remove link")}</button>
      </div>
    );
  }

  const block = selection?.kind === "block" ? design.blocks.find((item) => item.id === selection.id) : undefined;
  if (!block) {
    return (
      <div className="stack small">
        <p className="muted" style={{ margin: 0 }}>
          {t("Add blocks from the left. Drag a block to move it. Drag from the round port on its right side to another block to link them. Click a block to change its settings.")}
        </p>
        {problems.length > 0 ? (
          <div className="banner banner-warning" role="alert">
            <strong>{t("Fix these before running:")}</strong>
            <ul className="ls-problem-list">{problems.map((problem) => <li key={problem.message}>{problem.message}</li>)}</ul>
          </div>
        ) : null}
      </div>
    );
  }

  const change = (changes: Partial<LineBlock>) => onChange(updateBlock(design, block.id, changes));
  return (
    <div>
      <Field id="ls-name" label={t("Name")}>
        <input id="ls-name" value={block.name} maxLength={60} onChange={(event) => change({ name: event.target.value })}
          onBlur={() => { if (!block.name.trim()) change({ name: t(paletteLabel(block.kind === "machine" ? block.machineType : block.kind)) }); }} />
      </Field>
      {block.kind === "machine" ? (
        <>
          <Field id="ls-type" label={t("Machine type")}>
            <Select id="ls-type" value={block.machineType} onChange={(event) => {
              const info = machineTypeInfo(event.target.value);
              change({ machineType: info.type, cycleSeconds: info.cycleSeconds, setupMinutes: info.setupMinutes });
            }}>
              {MACHINE_TYPES.map((info) => <option key={info.type} value={info.type}>{t(info.label)}</option>)}
            </Select>
          </Field>
          <div className="ls-field-grid">
            <Field id="ls-cycle" label={t("Cycle time per part (s)")}>
              <NumberInput id="ls-cycle" value={block.cycleSeconds} max={86_400} onChange={(value) => change({ cycleSeconds: value })} />
            </Field>
            <Field id="ls-setup" label={t("Setup per job (min)")}>
              <NumberInput id="ls-setup" value={block.setupMinutes} max={10_000} onChange={(value) => change({ setupMinutes: value })} />
            </Field>
            <Field id="ls-scrap" label={t("Scrap (%)")}>
              <NumberInput id="ls-scrap" value={block.scrapPercent} max={100} onChange={(value) => change({ scrapPercent: value })} />
            </Field>
            <Field id="ls-breakdowns" label={t("Breakdowns per day")}>
              <NumberInput id="ls-breakdowns" value={block.breakdownsPerDay} max={100} onChange={(value) => change({ breakdownsPerDay: value })} />
            </Field>
            <Field id="ls-repair" label={t("Repair time (min)")}>
              <NumberInput id="ls-repair" value={block.repairMinutes} max={10_000} onChange={(value) => change({ repairMinutes: value })} />
            </Field>
          </div>
        </>
      ) : (
        <p className="small muted">{block.kind === "source" ? t("Parts of every job start here.") : t("Finished parts leave the line here.")}</p>
      )}
      <button type="button" className="button button-danger" onClick={() => { onChange(removeBlock(design, block.id)); onSelect(null); }}>
        {t("Remove block")}
      </button>
    </div>
  );
}

export function JobsPanel({ design, onChange }: { design: LineDesign; onChange: (design: LineDesign) => void }) {
  const t = useText();
  const change = (jobId: string, changes: Partial<LineJob>) =>
    onChange({ ...design, jobs: design.jobs.map((job) => job.id === jobId ? { ...job, ...changes } : job) });
  return (
    <div className="stack">
      <p className="small muted" style={{ margin: 0 }}>{t("Hours count from the start of the simulation (Day 1, 00:00).")}</p>
      {design.jobs.map((job, index) => (
        <div key={job.id} className="ls-job card compact">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <span className={`ls-job-swatch ls-job-${index % 6}`} aria-hidden="true" />
            <input aria-label={t("Job name")} className="inline-input" style={{ flex: 1 }} value={job.name} maxLength={60}
              onChange={(event) => change(job.id, { name: event.target.value })}
              onBlur={() => { if (!job.name.trim()) change(job.id, { name: `${t("Job")} ${index + 1}` }); }} />
            <button type="button" className="button button-small" aria-label={t("Remove {name}", { name: job.name })}
              onClick={() => onChange({ ...design, jobs: design.jobs.filter((item) => item.id !== job.id) })}>{t("Remove")}</button>
          </div>
          <div className="ls-field-grid ls-field-grid-3">
            <Field id={`ls-qty-${job.id}`} label={t("Quantity")}>
              <NumberInput id={`ls-qty-${job.id}`} value={job.quantity} min={1} max={20_000} step="1" integer
                onChange={(value) => change(job.id, { quantity: value })} />
            </Field>
            <Field id={`ls-start-${job.id}`} label={t("Start (hour)")}>
              <NumberInput id={`ls-start-${job.id}`} value={job.startHour} max={8_760} onChange={(value) => change(job.id, { startHour: value })} />
            </Field>
            <Field id={`ls-due-${job.id}`} label={t("Due (hour)")}>
              <NumberInput id={`ls-due-${job.id}`} value={job.dueHour} max={8_760} onChange={(value) => change(job.id, { dueHour: value })} />
            </Field>
          </div>
        </div>
      ))}
      <button type="button" className="button" onClick={() => onChange({ ...design, jobs: [...design.jobs, makeJob(design)] })}
        disabled={design.jobs.length >= 100}>{t("Add job")}</button>
    </div>
  );
}

/** `showDue` is off for a real order: this line ignores shifts and other orders, so "On time" here could be wrong. */
export function ResultsPanel({ result, design, unreachableNames, showDue }: {
  result: SimulationResult | null; design: LineDesign; unreachableNames: string[]; showDue: boolean;
}) {
  const t = useText();
  if (!result) return <p className="small muted">{t("Press Run to see results.")}</p>;
  const bottleneck = result.machines.find((machine) => machine.blockId === result.bottleneckId);
  const nameOf = (blockId: string) => design.blocks.find((block) => block.id === blockId)?.name ?? "";
  return (
    <div className="stack" data-testid="line-results">
      {!result.finished ? (
        <div className="banner banner-warning" role="alert">{t("The line did not finish within 365 days. Some jobs are not done.")}</div>
      ) : null}
      {unreachableNames.length > 0 ? (
        <div className="banner banner-warning">{t("No parts can reach:")} {unreachableNames.join(", ")}.</div>
      ) : null}
      <div className="ls-tiles">
        <div><div className="kpi-label">{t("All done")}</div><div className="ls-tile-value">{formatSimTime(result.endSeconds)}</div>
          <div className="small muted">{formatDuration(result.endSeconds)}</div></div>
        <div><div className="kpi-label">{t("Good parts")}</div><div className="ls-tile-value">{result.goodParts.toLocaleString()}</div>
          <div className="small muted">{result.scrappedParts.toLocaleString()} {t("scrapped")}</div></div>
        <div><div className="kpi-label">{t("Parts per hour")}</div><div className="ls-tile-value">{result.partsPerHour}</div></div>
        <div><div className="kpi-label">{t("Bottleneck")}</div><div className="ls-tile-value">{bottleneck ? nameOf(bottleneck.blockId) : t("None")}</div>
          {bottleneck ? <div className="small muted">{bottleneck.busyPercent}{t("% busy")}</div> : null}</div>
      </div>

      <div>
        <h3 className="section-title">{t("Jobs")}</h3>
        <div className="ls-table-wrap"><table className="data-table ls-table">
          <thead><tr><th>{t("Job")}</th><th>{t("Good")}</th><th>{t("Done at")}</th>{showDue ? <><th>{t("Due")}</th><th /></> : null}</tr></thead>
          <tbody>
            {result.jobs.map((job) => (
              <tr key={job.jobId}>
                <td>{job.name}</td>
                <td>{job.good}/{job.quantity}</td>
                <td>{job.finishSeconds === null ? t("Not done") : formatSimTime(job.finishSeconds)}</td>
                {showDue ? (
                  <>
                    <td>{formatSimTime(job.dueSeconds)}</td>
                    <td>{job.late ? <span className="badge badge-problem">{t("Late")}</span> : <span className="badge badge-done">{t("On time")}</span>}</td>
                  </>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>

      <div>
        <h3 className="section-title">{t("Machines")}</h3>
        <div className="ls-table-wrap"><table className="data-table ls-table">
          <thead><tr><th>{t("Machine")}</th><th>{t("Busy")}</th><th>{t("Setup")}</th><th>{t("Down")}</th><th>{t("Parts")}</th><th>{t("Max queue")}</th></tr></thead>
          <tbody>
            {result.machines.map((machine) => (
              <tr key={machine.blockId} className={machine.blockId === result.bottleneckId ? "ls-row-bottleneck" : undefined}>
                <td>{nameOf(machine.blockId)}</td>
                <td>
                  <div className="ls-bar" aria-hidden="true"><span style={{ width: `${Math.min(100, machine.busyPercent)}%` }} /></div>
                  {machine.busyPercent}%
                </td>
                <td>{machine.setupPercent}%</td>
                <td>{machine.downPercent}%</td>
                <td>{machine.partsMade}{machine.partsScrapped ? <span className="small muted"> (+{machine.partsScrapped} {t("scrap)")}</span> : null}</td>
                <td>{machine.maxQueue}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      </div>
    </div>
  );
}
