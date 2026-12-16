/**
 * Numbers the console says the same way everywhere: what model calls cost, how many tokens, how
 * long something took. A cost a provider did not report is never shown as $0 (spec §22).
 */
import { activeLocale, useT } from '../i18n';
import { fmtNum } from '../util';
import type { Spend } from './api';

/** US dollars, with as many decimals as a small amount needs to be told from nothing. */
export const usd = (v: number) =>
  new Intl.NumberFormat(activeLocale(), {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: v === 0 ? 0 : v < 0.01 ? 4 : v < 10 ? 2 : 0,
    minimumFractionDigits: 0,
  }).format(v);

/** 1,234,567 as "1.2M", or "123만" in Korean: a total of tokens is not read to the last digit. */
export const tokens = (n: number) =>
  new Intl.NumberFormat(activeLocale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);

/**
 * What calls cost: the sum providers reported; "at least" that when some calls reported nothing;
 * unknown when none did. No calls: nothing was spent, and it says so in words.
 */
export function Cost({ spend, detail = true }: { spend: Spend; detail?: boolean }) {
  const t = useT();
  if (spend.calls === 0) return <span className="adm-cost zero">{t('admin.cost.none')}</span>;
  if (spend.usd === null)
    return (
      <span className="adm-cost unknown" title={t('admin.cost.unknown.hint')}>
        {t('admin.cost.unknown')}
      </span>
    );
  return (
    <span className="adm-cost">
      {spend.unpriced > 0 ? t('admin.cost.atLeast', { usd: usd(spend.usd) }) : usd(spend.usd)}
      {detail && spend.unpriced > 0 && <small>{t.n('admin.cost.unpriced', spend.unpriced)}</small>}
    </span>
  );
}

/** Tokens, marked when some were counted here because the provider returned none. */
export function Tokens({ spend }: { spend: Spend }) {
  const t = useT();
  if (spend.calls === 0) return <span className="zero">–</span>;
  return (
    <span title={spend.estimated > 0 ? t.n('admin.tokens.estimated', spend.estimated) : fmtNum(spend.tokens)}>
      {tokens(spend.tokens)}
      {spend.estimated > 0 && <small className="adm-est">{t('admin.tokens.est')}</small>}
    </span>
  );
}

/** How long, from milliseconds: "12s", "3 min 20 s", "1 h 5 min". */
export function useDuration() {
  const t = useT();
  return (ms: number): string => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 60) return t('admin.dur.s', { n: s });
    const m = Math.floor(s / 60);
    if (m < 60) return s % 60 ? t('admin.dur.ms', { m, s: s % 60 }) : t('admin.dur.m', { n: m });
    const h = Math.floor(m / 60);
    if (h < 48) return m % 60 ? t('admin.dur.hm', { h, m: m % 60 }) : t('admin.dur.h', { n: h });
    return t('admin.dur.d', { n: fmtNum(Math.round((h / 24) * 10) / 10) });
  };
}
