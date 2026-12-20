import React, { useEffect, useRef, useState } from "react";
import { GoogleSignInButton } from "../components/GoogleSignInButton";
import { content, serifParts } from "./content";
import { clamp, drive, easeOutCubic, fitWordmark, range, scrollToTarget, startScroll, watchReveals } from "./scroll";
import "lenis/dist/lenis.css";
import "./landing.css";

interface LandingProps {
  onLogin: () => void;
  isLoggingIn: boolean;
  authError: string | null;
}

const Serif: React.FC<{ text: string }> = ({ text }) => (
  <>
    {serifParts(text).map((part, i) =>
      part.serif ? <em key={i} className="cj-serif">{part.text}</em> : <React.Fragment key={i}>{part.text}</React.Fragment>
    )}
  </>
);

// Journey geometry (viewBox 0 0 1080 340): four stations joined by three legs.
const NODES = [
  { x: 90, y: 250 },
  { x: 390, y: 110 },
  { x: 690, y: 250 },
  { x: 990, y: 110 },
];
const LEGS = [
  "M90 250 C 190 250, 270 110, 390 110",
  "M390 110 C 510 110, 570 250, 690 250",
  "M690 250 C 810 250, 870 110, 990 110",
];
// 0.06–0.92  the line draws leg by leg; a little scroll at each end to arrive and leave.
// Leg 1 (draft → form) also counts the form fields as they fill.
const WINDOW: [number, number] = [0.06, 0.92];

const SignIn: React.FC<LandingProps & { label: string }> = ({ onLogin, isLoggingIn, label }) => (
  <GoogleSignInButton onClick={onLogin} disabled={isLoggingIn} label={isLoggingIn ? content.hero.ctaBusy : label} />
);

export const Landing: React.FC<LandingProps> = (props) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const legRefs = useRef<(SVGPathElement | null)[]>([]);
  const nodeRefs = useRef<(SVGCircleElement | null)[]>([]);
  const riderRef = useRef<SVGGElement>(null);
  const countRef = useRef<HTMLSpanElement>(null);
  const barsRef = useRef<HTMLDivElement>(null);
  const wordRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const { journey } = content;

  // One loop for the page; stopped when the visitor signs in and the app replaces this view.
  useEffect(() => startScroll(), []);
  useEffect(() => (rootRef.current ? watchReveals(rootRef.current) : undefined), []);
  useEffect(() => (wordRef.current ? fitWordmark(wordRef.current) : undefined), []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let current = -1;
    const bars = barsRef.current ? Array.from(barsRef.current.children) as HTMLElement[] : [];
    return drive(stage, (p) => {
      const u = range(p, ...WINDOW) * LEGS.length; // 0 → 3
      legRefs.current.forEach((path, i) => {
        if (!path) return;
        path.style.strokeDashoffset = String(1 - easeOutCubic(clamp(u - i)));
      });
      const legIdx = clamp(Math.floor(u), 0, LEGS.length - 1);
      const leg = legRefs.current[legIdx];
      if (leg && riderRef.current) {
        const pt = leg.getPointAtLength(leg.getTotalLength() * easeOutCubic(clamp(u - legIdx)));
        riderRef.current.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
      }
      nodeRefs.current.forEach((node, i) => node?.classList.toggle("is-on", u >= i - 0.02));
      if (countRef.current) {
        countRef.current.textContent = String(Math.round(easeOutCubic(clamp(u - 1)) * journey.counterTotal));
      }
      const active = Math.min(journey.steps.length - 1, Math.floor(u + 0.15));
      if (active !== current) {
        current = active;
        bars.forEach((bar, i) => bar.classList.toggle("is-on", i <= active));
        setStep(active); // discrete: only when the step changes
      }
    });
  }, [journey.counterTotal, journey.steps.length]);

  const s = journey.steps[step];

  return (
    <div ref={rootRef} className="cj-landing">
      <header className="cj-nav">
        <span className="cj-brand">
          <img src="/icons/icon-192.png" alt="" width={28} height={28} />
          {content.nav.brand}
        </span>
        <nav className="cj-nav__links">
          <a href="/privacy.html">{content.nav.privacy}</a>
          <button type="button" className="cj-pill cj-pill--ghost" onClick={props.onLogin} disabled={props.isLoggingIn}>
            {content.nav.signIn}
          </button>
        </nav>
      </header>

      <main>
        <section className="cj-hero">
          <p className="cj-eyebrow" data-reveal>{content.hero.eyebrow}</p>
          <h1 className="cj-hero__title" data-reveal style={{ "--i": 1 } as React.CSSProperties}>
            {content.hero.title.map((line, i) => (
              <React.Fragment key={line}>
                {i > 0 ? " " : null}
                <span className="cj-line"><Serif text={line} /></span>
              </React.Fragment>
            ))}
          </h1>
          <p className="cj-lede" data-reveal style={{ "--i": 2 } as React.CSSProperties}>{content.hero.lede}</p>
          <div className="cj-actions" data-reveal style={{ "--i": 3 } as React.CSSProperties}>
            <SignIn {...props} label={content.hero.cta} />
            <button type="button" className="cj-pill cj-pill--ghost" onClick={() => scrollToTarget(`#${journey.id}`)}>
              {content.hero.secondary}
            </button>
          </div>
          {props.authError ? <p role="alert" className="cj-error">{props.authError}</p> : null}
          <p className="cj-readout" data-reveal style={{ "--i": 4 } as React.CSSProperties}>
            <span className="cj-dot" aria-hidden="true" /> {content.hero.readout}
          </p>
        </section>

        <section ref={stageRef} id={journey.id} className="cj-stage" aria-labelledby="cj-journey-title">
          <div className="cj-stage__pin">
            <div className="cj-stage__head">
              <h2 id="cj-journey-title" className="cj-h2">{journey.title}</h2>
              <p className="cj-readout" aria-hidden="true">
                {journey.counterLabel} <span ref={countRef} className="cj-count">0</span> / {journey.counterTotal}
              </p>
            </div>

            <svg className="cj-route" viewBox="0 0 1080 340" role="img" aria-label="One line drawn from your CV, to a draft, to the job form, to your tracker sheet.">
              <g fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2" strokeDasharray="3 7">
                {LEGS.map((d) => <path key={d} d={d} />)}
              </g>
              <g fill="none" strokeWidth="3" strokeLinecap="round">
                {LEGS.map((d, i) => (
                  <path key={d} ref={(el) => { legRefs.current[i] = el; }} d={d} pathLength={1} strokeDasharray="1 1" strokeDashoffset="1" stroke="var(--cj-accent)" />
                ))}
              </g>
              {NODES.map((n, i) => (
                <g key={i}>
                  <circle ref={(el) => { nodeRefs.current[i] = el; }} className="cj-node" cx={n.x} cy={n.y} r="9" />
                  <text className="cj-node__label" x={n.x} y={n.y + (n.y > 200 ? 46 : -28)} textAnchor="middle">
                    {journey.steps[i].node}
                  </text>
                </g>
              ))}
              <g ref={riderRef} transform={`translate(${NODES[0].x} ${NODES[0].y})`} aria-hidden="true">
                <circle r="18" fill="var(--cj-accent)" opacity="0.18" />
                <circle r="6" fill="var(--cj-accent)" />
              </g>
            </svg>

            <div className="cj-stage__body">
              <div className="cj-step" aria-live="polite">
                <div ref={barsRef} className="cj-bars" aria-hidden="true">
                  {journey.steps.map((st, i) => <span key={st.node} className={i === 0 ? "is-on" : ""} />)}
                </div>
                <h3 className="cj-step__title">{s.title}</h3>
                <p className="cj-step__body">{s.body}</p>
              </div>
              <div className={`cj-demo cj-demo--${s.demo.kind}`} aria-hidden="true">
                <div className="cj-demo__label">{s.demo.label}</div>
                <div className="cj-demo__text">{s.demo.text}</div>
                <div className="cj-demo__meta">{s.demo.meta}</div>
              </div>
            </div>
          </div>
        </section>

        <section className="cj-section">
          <p className="cj-eyebrow" data-reveal>{content.promises.eyebrow}</p>
          <h2 className="cj-h2" data-reveal style={{ "--i": 1 } as React.CSSProperties}><Serif text={content.promises.title} /></h2>
          <div className="cj-cards">
            {content.promises.items.map((item, i) => (
              <article key={item.title} className="cj-card" data-reveal style={{ "--i": i + 2 } as React.CSSProperties}>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="cj-section cj-where">
          <div>
            <p className="cj-eyebrow" data-reveal>{content.where.eyebrow}</p>
            <h2 className="cj-h2" data-reveal style={{ "--i": 1 } as React.CSSProperties}>{content.where.title}</h2>
            <p className="cj-lede" data-reveal style={{ "--i": 2 } as React.CSSProperties}>{content.where.body}</p>
          </div>
          <ul className="cj-points">
            {content.where.points.map((pt, i) => (
              <li key={pt} data-reveal style={{ "--i": i + 3 } as React.CSSProperties}><span className="cj-dot" aria-hidden="true" />{pt}</li>
            ))}
          </ul>
        </section>
      </main>

      <footer className="cj-close">
        <p className="cj-close__line" data-reveal>{content.close.line}</p>
        <div data-reveal style={{ "--i": 1 } as React.CSSProperties}><SignIn {...props} label={content.close.cta} /></div>
        <div className="cj-wordmark-wrap" aria-hidden="true">
          <div ref={wordRef} className="cj-wordmark">{content.close.wordmark}</div>
        </div>
        <div className="cj-foot">
          <span>{content.close.footer.maker}</span>
          <a href="/privacy.html">{content.close.footer.privacy}</a>
          <a href="/terms.html">{content.close.footer.terms}</a>
          <a href={`mailto:${content.close.footer.contact}`}>{content.close.footer.contact}</a>
        </div>
      </footer>
    </div>
  );
};
