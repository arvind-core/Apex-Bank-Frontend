import "./workspace.css";
import { Link, NavLink, Outlet, useMatches } from "react-router";
import {
  Ellipsis,
  Menu as MenuIcon,
  PanelLeftClose,
  PanelLeftOpen,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import { Brand } from "@/shared/ui/brand";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog, Overlay } from "@/shared/ui/overlay";
import { ThemeControl } from "@/shared/ui/theme-control";

function NavigationItems({ items, close }) {
  return items.map(({ label, to, icon: Icon }) => {
    const content = (
      <>
        <Icon size={19} aria-hidden="true" />
        <span>{label}</span>
      </>
    );
    return to ? (
      <NavLink key={label} end to={to} onClick={close} title={label}>
        {content}
      </NavLink>
    ) : (
      <span
        key={label}
        className="unavailable-nav"
        aria-disabled="true"
        aria-label={`${label}, unavailable`}
        title={`${label} is unavailable`}
      >
        {content}
      </span>
    );
  });
}

function MobileNavigation({ density, items }) {
  const [open, setOpen] = useState(false);
  const customer = density === "customer";
  const Icon = customer ? Ellipsis : MenuIcon;
  const drawer = (
    <Overlay
      drawer
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Button
          variant="ghost"
          className={customer ? "mobile-more" : "icon-button"}
          aria-label={customer ? "More navigation" : "Workspace navigation"}
        >
          <Icon />
          {customer && <span>More</span>}
        </Button>
      }
      title={customer ? "More" : "Workspace navigation"}
      description="Choose a workspace section."
    >
      <nav aria-label="Drawer navigation" className="workspace-nav">
        <NavigationItems items={items} close={() => setOpen(false)} />
      </nav>
    </Overlay>
  );
  return customer ? (
    <nav className="customer-bottom" aria-label="Mobile workspace navigation">
      <NavigationItems items={items.slice(0, 4)} />
      {drawer}
    </nav>
  ) : (
    <div className="staff-mobile">{drawer}</div>
  );
}

export function Workspace({
  density,
  title,
  home,
  items,
  identity,
  theme,
  onSignOut,
  context,
  notifications,
  search,
}) {
  const [collapsed, setCollapsed] = useState(false);
  const currentTitle = useMatches().at(-1)?.handle?.title ?? title;
  return (
    <div
      className="workspace"
      data-density={density}
      data-collapsed={collapsed}
    >
      <header className="workspace-top">
        {density !== "customer" && (
          <MobileNavigation density={density} items={items} />
        )}
        <Brand to={home} />
        <div className="workspace-context">{context}</div>
        <div className="toolbar-actions">
          {search}
          {notifications}
          <ThemeControl theme={theme} />
          <span
            className="identity-avatar"
            aria-label={`${identity.role.toLowerCase()} profile`}
            role="img"
          >
            <UserRound size={18} />
          </span>
          <ConfirmDialog
            trigger={<Button variant="secondary">Sign out</Button>}
            title="Sign out?"
            description="Signing out closes this workspace."
            confirmLabel="Sign out"
            onConfirm={onSignOut}
          />
        </div>
      </header>
      <aside className="workspace-side">
        <Button
          variant="ghost"
          className="icon-button"
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
        >
          {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
        </Button>
        <nav aria-label="Workspace navigation" className="workspace-nav">
          <NavigationItems items={items} />
        </nav>
      </aside>
      <main className="workspace-main" id="main" tabIndex={-1}>
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          {currentTitle === "Dashboard" ? (
            <span>{title}</span>
          ) : (
            <>
              <Link to={home}>{title}</Link>
              <span aria-hidden="true">/</span>
              <span aria-current="page">{currentTitle}</span>
            </>
          )}
        </nav>
        <Outlet />
      </main>
      {density === "customer" && (
        <MobileNavigation density={density} items={items} />
      )}
    </div>
  );
}
