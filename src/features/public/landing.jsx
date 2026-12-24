import "./landing.css";
import { useRef } from "react";
import { Link } from "react-router";
import {
  ArrowDown,
  ArrowRight,
  BriefcaseBusiness,
  Menu as MenuIcon,
  PiggyBank,
} from "lucide-react";
import { Brand } from "@/shared/ui/brand";
import { Button } from "@/shared/ui/button";
import { Menu, MenuItem } from "@/shared/ui/menu";
import { ThemeControl } from "@/shared/ui/theme-control";
import { formatInr } from "@/shared/format";
import { sections } from "./content";

function focusSection(id) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

function SectionLink({ id, children, onClick, ...props }) {
  return (
    <a
      {...props}
      href={`#${id}`}
      onClick={(event) => {
        onClick?.(event);
        focusSection(id);
      }}
    >
      {children}
    </a>
  );
}

function AccountPreview() {
  return (
    <figure className="preview">
      <div className="preview-top">
        <div className="preview-title">
          <img src="/peak.svg" alt="" width="25" height="25" /> Account overview
        </div>
        <figcaption>Illustrative preview</figcaption>
      </div>
      <div className="preview-balance">
        <div className="preview-facets" aria-hidden="true" />
        <span>Total balance</span>
        <strong aria-label="Balance masked">{formatInr("masked")}</strong>
      </div>
      <div className="preview-accounts">
        {[
          { name: "Savings", icon: PiggyBank },
          { name: "Current", icon: BriefcaseBusiness },
        ].map(({ name, icon: Icon }) => (
          <div className="preview-account" key={name}>
            <Icon size={20} aria-hidden="true" />
            <span>
              <strong>{name}</strong>
              <small aria-label="Account identifier masked">
                •••• &nbsp; ••••
              </small>
            </span>
          </div>
        ))}
      </div>
    </figure>
  );
}

export function Landing({ theme }) {
  const selectedSection = useRef(null);

  function focusSelectedSection(event) {
    const target = document.getElementById(selectedSection.current ?? "");
    selectedSection.current = null;
    if (!target) return;
    event.preventDefault();
    target.focus();
  }

  return (
    <>
      <header className="public-header">
        <div className="page-width public-toolbar">
          <Brand />
          <nav className="public-nav" aria-label="Main navigation">
            {sections.map(({ id, label }) => (
              <SectionLink key={id} id={id}>
                {label}
              </SectionLink>
            ))}
          </nav>
          <div className="toolbar-actions">
            <ThemeControl theme={theme} />
            <Button asChild variant="ghost" className="header-signin">
              <Link to="/register">Register</Link>
            </Button>
            <Button asChild variant="secondary" className="header-signin">
              <Link to="/login">Sign in</Link>
            </Button>
            <div className="public-menu">
              <Menu
                trigger={
                  <Button
                    variant="ghost"
                    className="icon-button"
                    aria-label="Main navigation"
                  >
                    <MenuIcon />
                  </Button>
                }
                label="Main navigation"
                onCloseAutoFocus={focusSelectedSection}
              >
                {sections.map(({ id, label }) => (
                  <MenuItem
                    key={id}
                    asChild
                    onSelect={() => {
                      selectedSection.current = id;
                    }}
                  >
                    <a href={`#${id}`}>{label}</a>
                  </MenuItem>
                ))}
                <MenuItem asChild>
                  <Link to="/register">Register</Link>
                </MenuItem>
                <MenuItem asChild>
                  <Link to="/login">Sign in</Link>
                </MenuItem>
              </Menu>
            </div>
          </div>
        </div>
      </header>
      <main id="main" className="page-width public-main" tabIndex={-1}>
        <section className="hero">
          <div className="hero-copy">
            <p className="eyebrow">
              <span /> Simulated Indian banking
            </p>
            <h1>
              Banking for <br />
              <em>every day.</em>
            </h1>
            <p className="hero-intro">
              Explore accounts, cards and loans in a simulated Indian bank.
            </p>
            <Button asChild>
              <a href="#accounts" onClick={() => focusSection("accounts")}>
                Explore accounts <ArrowRight size={18} aria-hidden="true" />
              </a>
            </Button>
          </div>
          <AccountPreview />
        </section>
        <div className="public-sections">
          <div className="sections-heading">
            <h2>Explore Apex Bank</h2>
            <ArrowDown size={19} aria-hidden="true" />
          </div>
          <div className="product-grid">
            {sections.map(({ id, icon: Icon, label, heading, body }) => (
              <section
                className="product"
                id={id}
                key={id}
                tabIndex={-1}
                aria-labelledby={`${id}-title`}
              >
                <div className="product-label">
                  <Icon size={20} aria-hidden="true" />
                  <span>{label}</span>
                </div>
                <h3 id={`${id}-title`}>{heading}</h3>
                <p>{body}</p>
              </section>
            ))}
          </div>
        </div>
      </main>
      <footer className="public-footer">
        <div className="page-width footer-inner">
          <Brand />
          <p>Simulated banking for demonstration. No real money is used.</p>
          <Link to="/employee/login">
            Employee entry <ArrowRight size={15} aria-hidden="true" />
          </Link>
        </div>
      </footer>
    </>
  );
}
