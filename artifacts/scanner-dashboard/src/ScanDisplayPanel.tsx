import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ChartNoAxesCombined,
  Check,
  ChevronDown,
  Link2,
  LockKeyhole,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldCheck,
  UserRound,
  UsersRound,
} from "lucide-react";
import {
  DEFAULT_FIELDS,
  SCAN_FIELDS,
  isScanFieldList,
} from "../../../shared/scanDisplay.mjs";
import CopyAddressButton from "./CopyAddressButton";
import "./scanDisplay.css";

type Guild = { id: string; name: string; hasBot: boolean };
type Preference = { fields: string[]; customized: boolean };
type Span = { type: string; text?: string; label?: string };
interface Recent {
  id: number;
  scannedAt: string;
  card: {
    heading: Span[];
    warning: string | null;
    mint: string;
    sections: { name: string; lines: Span[][]; fieldIds: string[] }[];
  };
}

const groups = [
  { name: "Market", icon: ChartNoAxesCombined },
  { name: "Holders", icon: UsersRound },
  { name: "Risk", icon: ShieldCheck },
  { name: "Links", icon: Link2 },
];
const presets = [
  { name: "Standard", fields: DEFAULT_FIELDS },
  {
    name: "Compact",
    fields: [
      "marketCap",
      "liquidity",
      "flow",
      "holders",
      "webacyRisk",
      "chartLinks",
    ],
  },
  {
    name: "Risk focus",
    fields: [
      "liquidity",
      "topHolders",
      "holders",
      "bundlers",
      "snipers",
      "dev",
      "earlyBuyers",
      "webacyRisk",
      "taxes",
      "deployer",
      "dumpHold",
      "chartLinks",
    ],
  },
  { name: "All fields", fields: SCAN_FIELDS.map((f) => f.id) },
];
const matches = (a: string[], b: string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));
const title = (spans: Span[]) =>
  spans
    .map((s) => s.text ?? s.label)
    .join("")
    .trim();
const time = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const prefsPath = (scope: string) =>
  "/api/scan-display?scope=" + encodeURIComponent(scope);

async function request<T>(url: string, init: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
  });
  if (!res.ok) {
    if (res.status === 401) throw new Error("Please sign in again.");
    if (res.status === 403)
      throw new Error("You no longer have permission to edit this server.");
    throw new Error("Scanny couldn’t reach the settings service. Try again.");
  }
  return res.json() as Promise<T>;
}

async function preferences(scope: string, init: RequestInit) {
  const data = await request<Preference>(prefsPath(scope), init);
  if (!isScanFieldList(data.fields))
    throw new Error("Couldn’t read the saved fields. Reload and try again.");
  return data;
}

function CardPreview({
  fields,
  scope,
  account,
}: {
  account: string;
  fields: string[];
  scope: string;
}) {
  const [picked, setPicked] = useState("latest");
  const recent = useQuery({
    queryKey: ["scan-recent", account, scope],
    queryFn: ({ signal }) =>
      request<{ scans: Recent[] }>(
        "/api/scan-display/recent?scope=" + encodeURIComponent(scope),
        { signal },
      ),
    retry: false,
    staleTime: 30_000,
  });
  const scans = recent.isError ? [] : (recent.data?.scans ?? []);
  const scan =
    picked === "example"
      ? undefined
      : (scans.find((x) => String(x.id) === picked) ?? scans[0]);
  const card = scan?.card;
  const preview =
    card?.sections.map((section) => ({
      group: section.name,
      rows: section.lines.flatMap((line, i) => {
        const id = section.fieldIds[i];
        if (id !== "risk" && !fields.includes(id)) return [];
        return [
          <div key={id} className="scan-line" data-field={id}>
            {line.map((s, j) =>
              s.type === "bold" ? (
                <strong key={j}>{s.text}</strong>
              ) : (
                <span key={j}>{s.text ?? s.label}</span>
              ),
            )}
          </div>,
        ];
      }),
    })) ??
    groups.map(({ name }) => ({
      group: name,
      rows: [
        ...(name === "Risk"
          ? [
              <div className="scan-line" key="risk">
                Risk rating <strong>Moderate</strong>
              </div>,
            ]
          : []),
        ...SCAN_FIELDS.filter(
          (f) => name === f.group && fields.includes(f.id),
        ).map((f) => (
          <div key={f.id} data-field={f.id} className="scan-line">
            {f.label} <strong>{f.sample}</strong>
          </div>
        )),
      ],
    }));
  return (
    <aside
      className="display-preview"
      id="scan-preview"
      aria-label="Scan card preview"
    >
      <div className="preview-caption">
        <h3>{scan ? "Recent scan" : "Example card"}</h3>
        <button
          aria-label="Refresh recent scans"
          type="button"
          disabled={recent.isFetching}
          onClick={() => void recent.refetch()}
        >
          <RefreshCw
            className={recent.isFetching ? "animate-spin" : ""}
            size={15}
          />
        </button>
      </div>
      {scans.length > 0 && (
        <div className="display-select preview-select">
          <select
            aria-label="Preview scan"
            value={scan ? String(scan.id) : "example"}
            onChange={(e) => setPicked(e.target.value)}
          >
            {scans.map((s) => (
              <option key={s.id} value={s.id}>
                {title(s.card.heading)} · {time(s.scannedAt)}
              </option>
            ))}
            <option value="example">Example with sample values</option>
          </select>
          <ChevronDown size={16} />
        </div>
      )}
      {recent.isError && (
        <p role="alert" className="display-warning">
          Recent scans unavailable. Showing example data.
        </p>
      )}
      {recent.isPending && <p role="status">Loading recent scans…</p>}
      <div className={card ? "preview-paper" : "preview-paper is-example"}>
        <div className="preview-token">
          <img src="/logo.svg" width="34" height="34" alt="" />
          <div>
            <h4>{card ? title(card.heading) : "Orbit · $ORBT"}</h4>
            {card ? (
              <div className="preview-mint">
                <code>
                  {card.mint.slice(0, 7)}…{card.mint.slice(-6)}
                </code>
                <CopyAddressButton
                  compact
                  address={card.mint}
                  label="Copy token address"
                />
              </div>
            ) : (
              <small>Illustrative data</small>
            )}
          </div>
        </div>
        {card?.warning && <p className="display-warning">{card.warning}</p>}
        {preview.map(
          ({ group, rows }) =>
            rows.length > 0 && (
              <section key={group}>
                <h5>{group}</h5>
                {rows}
              </section>
            ),
        )}
      </div>
      <p>
        {scan
          ? "Only available fields appear. Pick the example to see the full layout."
          : "This example uses sample values. Real cards omit unavailable data."}
      </p>
    </aside>
  );
}

export default function ScanDisplayPanel({
  role,
  discord,
  account,
}: {
  account: string;
  role?: string | null;
  discord: boolean;
}) {
  const client = useQueryClient();
  const [scope, setScope] = useState("me");
  const [drafts, setDrafts] = useState<Record<string, string[] | undefined>>(
    {},
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const guilds = useQuery({
    queryKey: ["display-servers", account],
    queryFn: ({ signal }) =>
      request<{ owned: Guild[] }>("/api/admin/discord/guilds", { signal }),
    enabled: role === "team" || role === "owner",
    retry: false,
    staleTime: 60_000,
  });
  const installed = (guilds.isError ? [] : (guilds.data?.owned ?? [])).filter(
    (g) => g.hasBot,
  );
  const current = installed.find((g) => g.id === scope);
  const personal = scope === "me";
  const saved = useQuery({
    queryKey: ["scan-display", account, scope],
    queryFn: ({ signal }) => preferences(scope, { signal }),
    retry: false,
    staleTime: 0,
  });
  const fields = drafts[scope] ?? saved.data?.fields ?? DEFAULT_FIELDS;
  const standard = matches(fields, DEFAULT_FIELDS);
  const changed =
    !!saved.data &&
    (!matches(fields, saved.data.fields) ||
      (!!drafts[scope] && standard && saved.data.customized));
  const writable =
    !saved.isError && !!saved.data && !saving && (personal || !!current);
  const hasDrafts = Object.values(drafts).some(Boolean);
  const change = (next: string[]) => {
    setMessage("");
    setFailure("");
    const unchanged =
      saved.data &&
      matches(next, saved.data.fields) &&
      !(saved.data.customized && matches(next, DEFAULT_FIELDS));
    setDrafts((prev) => ({ ...prev, [scope]: unchanged ? undefined : next }));
  };
  useEffect(() => {
    if (!hasDrafts) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDrafts]);

  async function save() {
    if (!writable || !changed) return;
    setSaving(true);
    setFailure("");
    setMessage("");
    try {
      await client.cancelQueries({
        queryKey: ["scan-display", account, scope],
      });
      const data = await preferences(
        scope,
        standard
          ? { method: "DELETE" }
          : {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                fields: SCAN_FIELDS.filter((f) => fields.includes(f.id)).map(
                  (f) => f.id,
                ),
              }),
            },
      );
      client.setQueryData(["scan-display", account, scope], data);
      setDrafts((prev) => ({ ...prev, [scope]: undefined }));
      setMessage(standard ? "Defaults restored" : "Changes saved");
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Couldn’t save changes.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="display-editor" aria-label="Scan card settings">
      <div className="display-head">
        <div>
          <h1 className="scanny-display">Scan cards</h1>
          <p>
            {personal
              ? discord
                ? "Choose what you see here and in your Discord DMs."
                : "Customize recent scans here. Use /display in Discord to edit your DMs."
              : "Changes apply to new and refreshed cards in this Discord server."}
          </p>
        </div>
        <label className="display-destination">
          <span>Editing</span>
          <span className="display-select">
            {personal ? <UserRound size={17} /> : <Server size={17} />}
            <select
              aria-label="Edit scan cards for"
              disabled={saving}
              value={scope}
              onChange={(e) => {
                setScope(e.target.value);
                setMessage("");
                setFailure("");
              }}
            >
              <option value="me">My view</option>
              {installed.length > 0 && (
                <optgroup label="Discord servers">
                  {installed.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {!personal && !current && (
                <option value={scope}>Unavailable server</option>
              )}
            </select>
            <ChevronDown size={16} />
          </span>
        </label>
      </div>
      {guilds.isError && (
        <div className="display-warning" role="alert">
          Couldn’t load managed servers.{" "}
          <button onClick={() => void guilds.refetch()}>Retry</button>
        </div>
      )}
      <div className="display-workbench">
        <div className="display-settings">
          <div className="display-presets">
            {presets.map((p) => (
              <button
                key={p.name}
                type="button"
                disabled={!writable}
                aria-pressed={matches(fields, p.fields)}
                onClick={() => change(p.fields)}
              >
                {p.name}
              </button>
            ))}
          </div>
          {saved.isError && (
            <div className="display-warning" role="alert">
              {saved.error.message}{" "}
              <button onClick={() => void saved.refetch()}>Retry</button>
            </div>
          )}
          {saved.isPending ? (
            <p className="display-loading" role="status">
              Loading saved fields…
            </p>
          ) : (
            <fieldset disabled={!writable}>
              <legend className="sr-only">Optional scan data</legend>
              {groups.map(({ name, icon: Icon }) => {
                const options = SCAN_FIELDS.filter((f) => f.group === name);
                const selected = options.filter((f) =>
                  fields.includes(f.id),
                ).length;
                return (
                  <section key={name} className="display-group">
                    <div className="display-group-title">
                      <Icon size={16} />
                      <h3>{name}</h3>
                      <span>
                        {selected} / {options.length}
                      </span>
                    </div>
                    <div className="display-options">
                      {options.map((f) => (
                        <label key={f.id}>
                          <input
                            type="checkbox"
                            aria-label={f.label}
                            checked={fields.includes(f.id)}
                            onChange={(e) =>
                              change(
                                e.target.checked
                                  ? [...fields, f.id]
                                  : fields.filter((id) => id !== f.id),
                              )
                            }
                          />
                          <span className="display-check">
                            <Check size={13} strokeWidth={3} />
                          </span>
                          <span>{f.label}</span>
                        </label>
                      ))}
                    </div>
                  </section>
                );
              })}
            </fieldset>
          )}
          <p className="display-lock">
            <LockKeyhole size={14} /> Token identity, risk rating, warnings and
            caller attribution stay visible.
          </p>
          <div className="display-save">
            <span
              role={failure ? "alert" : "status"}
              className={failure ? "display-warning" : ""}
            >
              {failure ||
                message ||
                (changed
                  ? "Unsaved changes"
                  : fields.length + " fields selected")}
            </span>
            {changed && (
              <button
                type="button"
                className="scanny-btn"
                disabled={saving}
                onClick={() => {
                  setDrafts((prev) => ({ ...prev, [scope]: undefined }));
                  setFailure("");
                  setMessage("");
                }}
              >
                <RotateCcw size={14} /> Undo
              </button>
            )}
            <button
              type="button"
              className="display-jump scanny-btn"
              onClick={() =>
                document
                  .getElementById("scan-preview")
                  ?.scrollIntoView({ block: "start" })
              }
            >
              Preview
            </button>
            <button
              type="button"
              className="scanny-btn scanny-btn-primary"
              disabled={!writable || !changed}
              onClick={() => void save()}
            >
              {saving
                ? "Saving…"
                : standard && changed
                  ? "Restore defaults"
                  : "Save changes"}
            </button>
          </div>
        </div>
        <CardPreview
          key={scope}
          account={account}
          fields={fields}
          scope={scope}
        />
      </div>
    </section>
  );
}
