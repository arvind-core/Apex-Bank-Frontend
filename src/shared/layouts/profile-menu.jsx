import { useRef, useState, useSyncExternalStore } from "react";
import { profilePath } from "@/shared/navigation/customer-paths";
import { Link } from "react-router";
import { UserRound } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Menu, MenuItem } from "@/shared/ui/menu";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { ThemeMenu } from "@/shared/ui/theme-control";

const empty = Object.freeze({});
const noAvatar = { get: () => empty, subscribe: () => () => {} };

export function ProfileMenu({
  avatar = noAvatar,
  securityPath,
  theme,
  onSignOut,
  staffIdentity,
}) {
  const presentation = useSyncExternalStore(avatar.subscribe, avatar.get);
  const [confirming, setConfirming] = useState(false);
  const button = useRef(null);
  const openingDialog = useRef(false);
  const initials = presentation.label
    ?.split(/\s+/)
    .slice(0, 2)
    .map((name) => [...name][0])
    .join("")
    .toLocaleUpperCase("en-IN");

  return (
    <>
      <Menu
        label="Profile"
        onCloseAutoFocus={(event) => {
          if (openingDialog.current) event.preventDefault();
          openingDialog.current = false;
        }}
        trigger={
          <Button
            ref={button}
            variant="ghost"
            className="icon-button profile-control"
            aria-label="Profile"
          >
            {presentation.url ? (
              <img
                src={presentation.url}
                alt=""
                onError={() => avatar.discard(presentation.url)}
              />
            ) : initials ? (
              <span aria-hidden="true">{initials}</span>
            ) : (
              <UserRound aria-hidden="true" />
            )}
          </Button>
        }
      >
        {presentation.label && (
          <div className="profile-name">{presentation.label}</div>
        )}
        {staffIdentity?.role === "ADMIN" && (
          <>
            <div className="profile-name">Admin account</div>
            <div className="profile-name admin-reference">
              Account reference {staffIdentity.userId}
            </div>
            <MenuItem asChild>
              <Link to="/admin/notifications">Notifications</Link>
            </MenuItem>
          </>
        )}
        {securityPath === "/customer/security" && (
          <MenuItem asChild>
            <Link to={profilePath}>Profile &amp; settings</Link>
          </MenuItem>
        )}
        {securityPath === "/manager/security" && (
          <MenuItem asChild>
            <Link to="/manager/notifications">Notifications</Link>
          </MenuItem>
        )}
        <ThemeMenu theme={theme} />
        <MenuItem asChild>
          <Link to={securityPath}>Security</Link>
        </MenuItem>
        <MenuItem
          onSelect={() => {
            openingDialog.current = true;
            setConfirming(true);
          }}
        >
          Sign out
        </MenuItem>
      </Menu>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          button.current?.focus();
        }}
        title="Sign out?"
        description="Signing out closes this workspace."
        confirmLabel="Sign out"
        onConfirm={onSignOut}
      />
    </>
  );
}
