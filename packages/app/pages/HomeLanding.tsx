import { useEffect } from "react";
import { NavLink } from "app/routing";
import { resolveCtaPosition, sendFunnelBeacon } from "app/analytics/funnelBeacon";
import { useTranslation } from "app/i18n/react";
import { LuArrowUpRight, LuDownload } from "react-icons/lu";
import { useIsLoggedIn } from "identity";

import WelcomeFaqAccordion from "./WelcomeFaqAccordion";
import { guestHomeBandVars } from "render/layout/guestHomeTone";
import "render/layout/naturePalette.css";
import "./HomeLanding.css";

// Guest home (Phase 2 revamp): minimal copy, single main stage prioritizing
// user-built Apps + persistent Agents working on user-owned data, zero heavy
// animation or Agent Runtime dependencies.
// Copy source of truth: docs/product-positioning.md (v0.5).
// Relay steps replay a real cross-machine run recorded 2026-10-04 on production
// (plan GPT @ Mac 9.7s, build DeepSeek @ Linux 12.7s, review Gemini @ Mac 17.7s, APPROVE).

const NS = "homeLandingV2";
const PUBLIC_SOURCE_URL = "https://github.com/nolotus/nolo";
const MAKER_SITE_URL = "https://nolotus.com";
const LIVE_DELIVERABLE_URL = "/game";
/**
 * Public, read-only share page (/share/:token) of the run shown in the stage.
 * Empty until the owner authorizes one — never point at a made-up or private dialog.
 */
const PUBLIC_RELAY_SHARE_URL: string = "";

type RelayStep = { role: string; model: string; machine: string; seconds: string };
type FlowStep = { num: string; title: string; body: string };
type FaqItem = { question: string; answer: string };

const HomeLanding = () => {
  const { t } = useTranslation();
  const isLoggedIn = useIsLoggedIn();
  useEffect(() => sendFunnelBeacon({ event: "landing_view" }), []);

  const relay = t(`${NS}.relay.steps`, { returnObjects: true }) as RelayStep[];
  const steps = t(`${NS}.steps.items`, { returnObjects: true }) as FlowStep[];
  const traits = t(`${NS}.traits`, { returnObjects: true }) as string[];
  const faqItems = t(`${NS}.faq.items`, { returnObjects: true }) as FaqItem[];
  const trust = t(`${NS}.closing.trust`, { returnObjects: true }) as string[];

  const actions = (
    <div className="hl-actions">
      {isLoggedIn ? (
        <NavLink
          to="/chat"
          className="hl-btn hl-btn-primary"
        >
          {t(`${NS}.cta.workspace`)}
        </NavLink>
      ) : (
        <NavLink
          to="/signup"
          className="hl-btn hl-btn-primary"
          onClick={(e) =>
            sendFunnelBeacon({
              event: "cta_click",
              which: "signup",
              position: resolveCtaPosition(e.currentTarget),
            })
          }
        >
          {t(`${NS}.cta.primary`)}
        </NavLink>
      )}
      <NavLink
        to="/downloads"
        className="hl-btn hl-btn-secondary"
        onClick={(e) =>
          sendFunnelBeacon({
            event: "cta_click",
            which: "download",
            position: resolveCtaPosition(e.currentTarget),
          })
        }
      >
        <LuDownload size={16} aria-hidden="true" />
        <span>{t(`${NS}.cta.download`)}</span>
      </NavLink>
    </div>
  );

  return (
    <div className="home-landing" style={guestHomeBandVars()}>
      <section className="hl-hero" aria-labelledby="hl-title">
        <div className="hl-shell">
          <h1 id="hl-title" className="hl-title">
            {t(`${NS}.hero.title`)}
          </h1>
          <p className="hl-lead">{t(`${NS}.hero.lead`)}</p>
          {actions}
          <p className="hl-starter-note">{t(`${NS}.cta.starterNote`)}</p>

          {/* Single main stage: static SSR showcase shell (zero CLS)
              highlighting user-built Apps on user data + persistent Agent relay. */}
          <div className="hl-stage" role="region" aria-label={t(`${NS}.stage.label`)}>
            <div className="hl-stage-grid">
              <div className="hl-stage-app">
                <p className="hl-stage-eyebrow">{t(`${NS}.stage.appEyebrow`)}</p>
                <h2 className="hl-stage-title">{t(`${NS}.stage.appTitle`)}</h2>
                <p className="hl-stage-desc">{t(`${NS}.stage.appDesc`)}</p>
                <div className="hl-stage-chips" aria-hidden="true">
                  <span>App</span>
                  <span>Table</span>
                  <span>Page</span>
                  <span>Memory</span>
                </div>
                <div className="hl-stage-deliverable">
                  <div className="hl-deliverable-copy">
                    <span className="hl-deliverable-tag">{t(`${NS}.stage.deliverableTag`)}</span>
                    <strong>{t(`${NS}.stage.deliverableTitle`)}</strong>
                    <p>{t(`${NS}.stage.deliverableDesc`)}</p>
                  </div>
                  <a
                    className="hl-deliverable-link"
                    href={LIVE_DELIVERABLE_URL}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>{t(`${NS}.stage.deliverableAction`)}</span>
                    <LuArrowUpRight size={14} aria-hidden="true" />
                  </a>
                </div>
              </div>

              <div className="hl-stage-relay">
                <p className="hl-stage-eyebrow">{t(`${NS}.relay.label`)}</p>
                <ol className="hl-relay" aria-label={t(`${NS}.relay.label`)}>
                  {relay.map((step, index) => (
                    <li key={step.role} className="hl-relay-step">
                      <span className={`hl-dot hl-dot-${index}`} aria-hidden="true" />
                      <span className="hl-relay-who">
                        <b>{step.role}</b> {step.model}
                      </span>
                      <span className="hl-relay-where">
                        {step.machine} · {step.seconds}
                      </span>
                    </li>
                  ))}
                  <li className="hl-relay-done">✓ {t(`${NS}.relay.done`)}</li>
                </ol>
                <div className="hl-relay-meta">
                  <p className="hl-relay-note">{t(`${NS}.relay.note`)}</p>
                  {PUBLIC_RELAY_SHARE_URL && (
                    <a className="hl-relay-run" href={PUBLIC_RELAY_SHARE_URL}>
                      <span>{t(`${NS}.relay.viewRun`)}</span>
                      <LuArrowUpRight size={14} aria-hidden="true" />
                    </a>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="hl-section" aria-labelledby="hl-steps-title">
        <div className="hl-shell">
          <h2 id="hl-steps-title" className="hl-h2">
            {t(`${NS}.steps.title`)}
          </h2>
          <ol className="hl-steps">
            {steps.map((step) => (
              <li key={step.num} className="hl-step-card">
                <span className="hl-step-num">{step.num}</span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
              </li>
            ))}
          </ol>
          <p className="hl-traits">{traits.join(" · ")}</p>
        </div>
      </section>

      <section className="hl-section hl-faq-section" aria-labelledby="hl-faq-title">
        <div className="hl-shell hl-shell-narrow">
          <h2 id="hl-faq-title" className="hl-h2">
            {t(`${NS}.faq.title`)}
          </h2>
          <WelcomeFaqAccordion items={faqItems} className="hl-faq" />
        </div>
      </section>

      <section className="hl-closing" aria-label={t(`${NS}.closing.label`)}>
        <div className="hl-shell">
          <h2 className="hl-closing-title">{t(`${NS}.closing.title`)}</h2>
          {actions}
          <p className="hl-trust">
            {trust.join(" · ")} ·{" "}
            <a href={PUBLIC_SOURCE_URL} target="_blank" rel="noreferrer">
              {t(`${NS}.closing.source`)}
            </a>
          </p>
          <p className="hl-maker">
            {t(`${NS}.closing.makerLead`)}{" "}
            <a href={MAKER_SITE_URL} target="_blank" rel="noreferrer">
              nolotus.com
            </a>{" "}
            · {t(`${NS}.closing.makerNote`)}
          </p>
        </div>
      </section>
    </div>
  );
};

export default HomeLanding;
