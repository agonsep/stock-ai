import { useState } from "react";
import type { Settings } from "../types";

interface Props {
  settings: Settings;
  onSave: (s: Settings) => void;
}

export default function SettingsView({ settings, onSave }: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [saved, setSaved] = useState(false);

  const st = draft.snaptrade;
  const setSnap = (patch: Partial<Settings["snaptrade"]>) =>
    setDraft({ ...draft, snaptrade: { ...st, ...patch } });
  const al = draft.alpaca;
  const setAlpaca = (patch: Partial<Settings["alpaca"]>) =>
    setDraft({ ...draft, alpaca: { ...al, ...patch } });
  const ag = draft.agent;
  const setAgent = (patch: Partial<Settings["agent"]>) =>
    setDraft({ ...draft, agent: { ...ag, ...patch } });

  const save = () => {
    onSave(draft);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  };

  return (
    <div className="panel settings-panel">
      <h2>Settings</h2>

      <label className="field">
        <span>Quote refresh interval (seconds)</span>
        <input
          type="number"
          min={5}
          max={300}
          value={draft.refresh_secs}
          onChange={(e) =>
            setDraft({ ...draft, refresh_secs: Math.max(5, Number(e.target.value) || 20) })
          }
        />
      </label>

      <h3>SnapTrade (Fidelity connection)</h3>
      <p className="hint">
        Get these from your SnapTrade dashboard. They are stored only on this computer, in
        your local app-data folder.
      </p>
      <label className="field">
        <span>Client ID</span>
        <input
          value={st.client_id}
          onChange={(e) => setSnap({ client_id: e.target.value.trim() })}
          placeholder="YOUR-CLIENT-ID"
        />
      </label>
      <label className="field">
        <span>Consumer Key</span>
        <input
          type="password"
          value={st.consumer_key}
          onChange={(e) => setSnap({ consumer_key: e.target.value.trim() })}
          placeholder="••••••••"
        />
      </label>
      <label className="field">
        <span>User ID — leave blank for personal keys (commercial keys only)</span>
        <input
          value={st.user_id}
          onChange={(e) => setSnap({ user_id: e.target.value.trim() })}
        />
      </label>

      <h3>Alpaca (trading)</h3>
      <p className="hint">
        Keys from your Alpaca dashboard. Keep <em>paper trading</em> on until you fully trust
        the setup.
      </p>
      <label className="field">
        <span>API Key ID</span>
        <input
          value={al.api_key}
          onChange={(e) => setAlpaca({ api_key: e.target.value.trim() })}
        />
      </label>
      <label className="field">
        <span>API Secret</span>
        <input
          type="password"
          value={al.api_secret}
          onChange={(e) => setAlpaca({ api_secret: e.target.value.trim() })}
          placeholder="••••••••"
        />
      </label>
      <label className="field-inline">
        <input
          type="checkbox"
          checked={al.paper}
          onChange={(e) => setAlpaca({ paper: e.target.checked })}
        />
        <span>Paper trading (simulated money — strongly recommended)</span>
      </label>

      <h3>Trading agent (Claude)</h3>
      <label className="field">
        <span>Anthropic API key</span>
        <input
          type="password"
          value={ag.anthropic_api_key}
          onChange={(e) => setAgent({ anthropic_api_key: e.target.value.trim() })}
          placeholder="sk-ant-…"
        />
      </label>
      <label className="field">
        <span>Max dollars per order (hard guardrail, enforced in the app)</span>
        <input
          type="number"
          min={1}
          value={ag.max_order_usd}
          onChange={(e) =>
            setAgent({ max_order_usd: Math.max(1, Number(e.target.value) || 100) })
          }
        />
      </label>

      <h3>Autopilot (autonomous trading — paper accounts only)</h3>
      <p className="hint">
        These limits are hard guardrails enforced in the app&apos;s native code on every
        autonomous order. Autopilot refuses to run on a live account, no override.
      </p>
      <label className="field">
        <span>Minutes between cycles (each cycle costs API tokens)</span>
        <input
          type="number"
          min={5}
          max={240}
          value={ag.auto_interval_mins}
          onChange={(e) =>
            setAgent({ auto_interval_mins: Math.max(5, Number(e.target.value) || 15) })
          }
        />
      </label>
      <label className="field">
        <span>Max autonomous trades per day</span>
        <input
          type="number"
          min={1}
          value={ag.auto_max_trades_per_day}
          onChange={(e) =>
            setAgent({ auto_max_trades_per_day: Math.max(1, Math.round(Number(e.target.value) || 5)) })
          }
        />
      </label>
      <label className="field">
        <span>Max total dollars traded per day</span>
        <input
          type="number"
          min={1}
          value={ag.auto_max_daily_notional_usd}
          onChange={(e) =>
            setAgent({ auto_max_daily_notional_usd: Math.max(1, Number(e.target.value) || 300) })
          }
        />
      </label>
      <label className="field">
        <span>Max position size per symbol (% of equity)</span>
        <input
          type="number"
          min={1}
          max={100}
          value={ag.auto_max_position_pct}
          onChange={(e) =>
            setAgent({
              auto_max_position_pct: Math.min(100, Math.max(1, Number(e.target.value) || 20)),
            })
          }
        />
      </label>
      <label className="field">
        <span>Daily loss circuit breaker (% below yesterday&apos;s close halts trading)</span>
        <input
          type="number"
          min={0.1}
          max={50}
          step={0.1}
          value={ag.auto_max_daily_loss_pct}
          onChange={(e) =>
            setAgent({
              auto_max_daily_loss_pct: Math.min(50, Math.max(0.1, Number(e.target.value) || 2)),
            })
          }
        />
      </label>

      <div className="toolbar">
        <button className="primary" onClick={save}>
          {saved ? "Saved ✓" : "Save settings"}
        </button>
      </div>
    </div>
  );
}
