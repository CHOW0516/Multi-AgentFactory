// Settings > Company details: what the order confirmation PDF says about the factory.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch } from "../../api/client";
import type { CompanyDetails } from "../../api/types";
import { QueryState } from "../../components/QueryState";
import { errorText } from "../../components/server-text";
import { useText } from "../../i18n/locale";
import { Icon } from "../../shell/icons";

const FIELDS: { key: keyof CompanyDetails; label: string; limit: number }[] = [
  { key: "company_name", label: "Company name", limit: 200 },
  { key: "company_address", label: "Company address", limit: 200 },
  { key: "company_phone", label: "Phone", limit: 60 },
  { key: "company_email", label: "Email", limit: 200 },
  { key: "payment_terms", label: "Payment terms", limit: 200 },
];

export function CompanyTab() {
  const companyQuery = useQuery({ queryKey: ["settings", "company"], queryFn: () => apiFetch<CompanyDetails>("/settings/company") });
  return <QueryState query={companyQuery}>{(company) => <CompanyForm company={company} />}</QueryState>;
}

function CompanyForm({ company }: { company: CompanyDetails }) {
  const t = useText();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(company);
  const save = useMutation({
    mutationFn: (body: CompanyDetails) => apiFetch<CompanyDetails>("/settings/company", { method: "PUT", body }),
    onSuccess: (saved) => {
      setDraft(saved);
      queryClient.setQueryData(["settings", "company"], saved);
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
  });
  return (
    <form className="card compact" style={{ maxWidth: 560 }} aria-label={t("Company details")} onSubmit={(event) => {
      event.preventDefault();
      save.mutate(draft);
    }}>
      <h2 className="section-title">{t("Company details")}</h2>
      <p className="small muted">{t("Printed on the order confirmation PDF that goes to customers. The PDF is attached once there is a company name. Empty lines are left out.")}</p>
      {FIELDS.map(({ key, label, limit }) => (
        <div className="field" key={key}>
          <label htmlFor={`company-${key}`}>{t(label)}</label>
          <input id={`company-${key}`} value={draft[key]} maxLength={limit}
            placeholder={key === "payment_terms" ? t("For example: 30 days from invoice date") : undefined}
            onChange={(event) => { save.reset(); setDraft({ ...draft, [key]: event.target.value }); }} />
        </div>
      ))}
      {save.isError ? <p className="error-text" role="alert">{t("Could not save:")} {errorText(save.error)}</p> : null}
      <div className="row">
        <button type="submit" className="button button-primary" disabled={save.isPending}>{t("Save")}</button>
        {save.isSuccess ? <p className="small inline-icon inline-icon-ok" role="status"><Icon name="check" size={13} /> {t("Saved.")}</p> : null}
      </div>
    </form>
  );
}
