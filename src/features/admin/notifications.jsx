import { choices, label } from "./labels";
import { useRef, useState } from "react";
import { useParams, Link } from "react-router";
import { useDispatch } from "react-redux";
import { Popover } from "radix-ui";
import { Bell } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { useNoticeTime } from "@/shared/http/use-notice-expiry";
import { istStart, nextDay } from "@/shared/http/history-paths";
import {
  notifications,
  unread,
  readAll,
  noticeFilters,
  notificationTypes,
  priorities,
} from "@/shared/http/self-service";
import { adminInbox, adminNotice } from "@/shared/navigation/admin-paths";
import { useAdmin } from "./context";
import { useAdminRead, refreshAdminInbox } from "./queries";
import { ErrorText, FilterBar, Pager, ReadView, Time } from "./read-ui";

const filters = [
  {
    key: "read",
    title: "Read status",
    choices: [
      ["false", "Unread"],
      ["true", "Read"],
    ],
    normalize: (value) => value === "true",
  },
  { key: "priority", title: "Priority", choices: choices(priorities) },
  {
    key: "notificationType",
    title: "Notification type",
    choices: choices(notificationTypes),
  },
  { key: "from", title: "From (IST)", inputType: "date", normalize: istStart },
  {
    key: "until",
    title: "Through (IST)",
    inputType: "date",
    normalize: (value) => istStart(nextDay(value)),
  },
];

// The bank retains pending funding notices according to the request's state.
const retainedByBank = (item) => item.type === "FUNDING_REQUEST_PENDING";

function useVisibleNotices(clock, items = []) {
  const timed = items.filter((item) => !retainedByBank(item));
  const time = useNoticeTime(clock, timed, Math.max);
  const visible = items.filter(
    (item) => retainedByBank(item) || Date.parse(item.validUntil) > time,
  );
  return { visible, expired: visible.length < items.length };
}

function Notice({ item, detail, close }) {
  return (
    <article className="manager-card admin-flow">
      <h2>
        {detail ? (
          item.title
        ) : (
          <Link onClick={close} to={adminNotice(item.id)}>
            {item.title}
          </Link>
        )}
      </h2>
      <p className="muted">
        {item.read ? "Read" : "Unread"} · {label(item.priority)} priority ·{" "}
        <Time value={item.createdAt} />
      </p>
      <p>{item.message}</p>
      {detail && <p>{label(item.type)}</p>}
      {detail && item.to && <Link to={item.to}>View related records</Link>}
    </article>
  );
}

function Preview({ close }) {
  const query = useAdminRead(notifications, { page: 0, pageSize: 4 });
  const { visible, expired } = useVisibleNotices(
    query.data?.clock,
    query.data?.items,
  );
  return (
    <>
      <ReadView query={query} heading="Notifications unavailable">
        {() => (
          <>
            {visible.map((item) => (
              <Notice key={item.id} item={item} close={close} />
            ))}
            {expired ? (
              <>
                <p role="status">The preview contains expired notifications.</p>
                <Button variant="secondary" onClick={query.refresh}>
                  Refresh preview
                </Button>
              </>
            ) : (
              !visible.length && <p>No notifications yet.</p>
            )}
          </>
        )}
      </ReadView>
      <Link onClick={close} to={adminInbox}>
        View all notifications
      </Link>
    </>
  );
}

export function AdminBell() {
  const [open, setOpen] = useState(false);
  const query = useAdminRead(unread);
  const num = query.isError ? null : query.data?.count;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) query.refresh();
      }}
    >
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          className="icon-button admin-bell"
          aria-label={
            num == null
              ? "Notifications, unread count unavailable"
              : `Notifications, ${num} unread`
          }
        >
          <Bell aria-hidden="true" />
          {num > 0 && <span aria-hidden="true">{num > 99 ? "99+" : num}</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="menu admin-flow admin-notice-preview"
          sideOffset={8}
          align="end"
          aria-label="Notification preview"
        >
          <h2>Notifications</h2>
          <p role="status">
            {num == null ? "Unread count unavailable" : num + " unread"}
          </p>
          <Preview close={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function AdminInbox() {
  const { notificationId: id } = useParams();
  const [params, setParams] = useState({ page: 0, pageSize: 20 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const { key, notice } = useAdmin();
  const dispatch = useDispatch();
  const inFlight = useRef(false);
  const path = id ? notifications + "/" + id : notifications;
  const query = useAdminRead(path, id ? undefined : params);
  const items = id && query.data ? [query.data] : query.data?.items;
  const { visible, expired } = useVisibleNotices(query.data?.clock, items);

  async function mark(item) {
    if (inFlight.current || (item && !visible.includes(item))) return;
    inFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const result = await notice({
        path: item ? notifications + "/" + item.id + "/read" : readAll,
        method: "POST",
      });
      if (result.error) setError(result.error);
      refreshAdminInbox(dispatch, key);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section className="admin-flow">
      <h1>{id ? "Notification" : "Notifications"}</h1>
      <div className="manager-bar">
        {id ? (
          <Link to={adminInbox}>Back to notifications</Link>
        ) : (
          <ConfirmDialog
            title="Mark all notifications as read?"
            description="This applies to your entire inbox, including notifications outside the current filters."
            confirmLabel="Mark all as read"
            trigger={
              <Button variant="secondary" disabled={busy || query.isError}>
                Mark all as read
              </Button>
            }
            onConfirm={() => mark()}
          />
        )}
        <Button
          variant="secondary"
          onClick={() => refreshAdminInbox(dispatch, key)}
        >
          Refresh notifications
        </Button>
      </div>
      {!id && (
        <FilterBar
          fields={filters}
          applied={params}
          validate={(value) => noticeFilters.safeParse(value).success}
          onApply={(value) => setParams({ page: 0, pageSize: 20, ...value })}
        />
      )}
      <ErrorText error={error} />
      <ReadView query={query} heading="Notification unavailable">
        {(data) => (
          <>
            {expired && (
              <p role="status">
                Use Refresh notifications to check current records.
              </p>
            )}
            {!expired && !visible.length && <p>No matching notifications.</p>}
            {visible.map((item) => (
              <section key={item.id} className="admin-flow">
                <Notice item={item} detail={Boolean(id)} />
                {!item.read && (
                  <div>
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => mark(item)}
                    >
                      Mark read
                    </Button>
                  </div>
                )}
              </section>
            ))}
            {!id && (
              <Pager
                data={data}
                maxPage={1000}
                change={(page) => setParams({ ...params, page })}
              />
            )}
          </>
        )}
      </ReadView>
    </section>
  );
}
