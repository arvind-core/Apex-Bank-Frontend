import { useState, useEffect, useRef } from "react";
import { useDispatch } from "react-redux";
import { Link, useLocation, useParams } from "react-router";
import { Popover } from "radix-ui";
import { Bell } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { useClock } from "@/shared/verification/clock";
import { managerInbox, managerNotice } from "@/shared/navigation/manager-paths";
import {
  notifications,
  unread,
  readAll,
  idPath,
  notificationTypes,
  priorities,
  noticeFilters,
} from "@/shared/http/self-service";
import { istStart, nextDay } from "@/shared/http/history-paths";
import { useBranch } from "./branch-context";
import { useInboxQuery, refreshInbox } from "./queries";
import { BankTime, FilterBar, Pager, ReadView } from "./read-ui";
import { label, options } from "./labels";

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
  { key: "priority", title: "Priority", choices: options(priorities) },
  {
    key: "notificationType",
    title: "Notification type",
    choices: options(notificationTypes),
  },
  { key: "from", title: "From (IST)", inputType: "date", normalize: istStart },
  {
    key: "until",
    title: "Through (IST)",
    inputType: "date",
    normalize: (value) => istStart(nextDay(value)),
  },
];

function useNoticeExpiry(query, items) {
  const { handle } = useBranch();
  const dispatch = useDispatch();
  const last = useRef();
  const deadline =
    items?.length && query.serverAt
      ? query.observedAt +
        Math.min(...items.map((item) => Date.parse(item.validUntil))) -
        query.serverAt -
        1000
      : 0;
  const { mono } = useClock(deadline, 0, 30000);
  const expired = deadline !== 0 && mono >= deadline;
  useEffect(() => {
    if (expired && last.current !== deadline) {
      last.current = deadline;
      refreshInbox(dispatch, handle.key);
    }
  }, [deadline, expired, handle, dispatch]);
  return expired;
}

function Notice({ item, detail, close }) {
  return (
    <article className="manager-card manager-flow">
      {detail ? (
        <h2>{item.title}</h2>
      ) : (
        <Link onClick={close} to={managerNotice(item.id)}>
          {item.title}
        </Link>
      )}
      <p className="muted">
        {item.read ? "Read" : "Unread"} · {label(item.priority)} priority ·{" "}
        <BankTime value={item.createdAt} /> IST
      </p>
      <p>{item.message}</p>
      {detail && (
        <>
          <p>
            {label(item.type)} · Available until{" "}
            <BankTime value={item.validUntil} /> IST
          </p>
          {item.to && <Link to={item.to}>View related records</Link>}
        </>
      )}
    </article>
  );
}

function Preview({ close }) {
  const query = useInboxQuery(notifications, { page: 0, pageSize: 4 });
  const expired = useNoticeExpiry(query, query.data?.items);
  return (
    <div className="manager-flow">
      <ReadView inbox query={query} busy="Loading notifications…">
        {(data) =>
          expired ? (
            <p role="status">Checking current notifications…</p>
          ) : data.items.length ? (
            data.items.map((item) => (
              <Notice key={item.id} item={item} close={close} />
            ))
          ) : (
            <p>No notifications yet.</p>
          )
        }
      </ReadView>
      <Link onClick={close} to={managerInbox}>
        View all notifications
      </Link>
    </div>
  );
}

export function ManagerBell() {
  const [open, setOpen] = useState(false);
  const count = useInboxQuery(unread);
  const num = count.isError ? null : count.data?.count;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) count.refresh();
      }}
    >
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          className="icon-button manager-bell"
          aria-label={
            num == null
              ? "Notifications, unread count unavailable"
              : "Notifications, " + num + " unread"
          }
        >
          <Bell aria-hidden="true" />
          {num > 0 && <span aria-hidden="true">{num > 99 ? "99+" : num}</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="menu manager-preview"
          align="end"
          sideOffset={8}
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

function Inbox({ id }) {
  const [params, setParams] = useState({ page: 0, pageSize: 20 });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { handle, result } = useBranch();
  const dispatch = useDispatch();
  const query = useInboxQuery(
    id ? idPath(notifications, id) : notifications,
    id ? undefined : params,
  );
  const items = id && query.data ? [query.data] : query.data?.items;
  const expired = useNoticeExpiry(query, items);
  async function mark(item) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const path = item ? idPath(notifications, item.id) + "/read" : readAll;
      const response = await handle.notice(
        { path, method: "POST" },
        undefined,
        result.noticeScope,
      );
      if (!response.data)
        setError(
          response.error?.status === 404
            ? "This notification has expired or is unavailable."
            : "The bank could not confirm the read update. Check your inbox again.",
        );
      else refreshInbox(dispatch, handle.key);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="manager-flow">
      <div className="manager-bar">
        {id ? (
          <Link to={managerInbox}>Back to notifications</Link>
        ) : (
          <ConfirmDialog
            title="Mark all as read?"
            description="This applies to your entire accessible inbox, including notifications outside these filters."
            confirmLabel="Mark all as read"
            trigger={
              <Button variant="secondary" disabled={busy}>
                Mark all as read
              </Button>
            }
            onConfirm={() => mark()}
          />
        )}
        <Button
          variant="secondary"
          onClick={() => refreshInbox(dispatch, handle.key)}
        >
          Refresh notifications
        </Button>
      </div>
      {!id && (
        <FilterBar
          applied={params}
          fields={filters}
          validate={(values) => noticeFilters.safeParse(values).success}
          onApply={(values) => setParams({ ...values, page: 0, pageSize: 20 })}
        />
      )}
      {error && (
        <p role="alert" className="feedback-error">
          {error}
        </p>
      )}
      <ReadView inbox query={query} busy="Loading notifications…">
        {(data) =>
          expired ? (
            <p role="status">Checking current notifications…</p>
          ) : (
            <>
              {items.length ? (
                items.map((item) => (
                  <section key={item.id} className="manager-flow">
                    <Notice item={item} detail={!!id} />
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
                ))
              ) : (
                <p>No matching notifications.</p>
              )}
              {!id && (
                <Pager
                  data={data}
                  maxPage={1000}
                  change={(page) => setParams({ ...params, page })}
                />
              )}
            </>
          )
        }
      </ReadView>
    </div>
  );
}

export function ManagerInbox() {
  const { notificationId: id } = useParams();
  const { pathname, search, hash } = useLocation();
  const { handle, result } = useBranch();
  const valid =
    pathname === (id ? managerNotice(id) : managerInbox) && !search && !hash;
  return (
    <>
      <h1>{id ? "Notification" : "Notifications"}</h1>
      {!valid ? (
        <p>Notification unavailable.</p>
      ) : handle ? (
        <Inbox key={result.noticeScope + ":" + id} id={id} />
      ) : (
        <p role="status">Opening inbox…</p>
      )}
    </>
  );
}
