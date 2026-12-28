import { useState, useEffect, useRef } from "react";
import { Link, useLocation, useParams } from "react-router";
import { skipToken } from "@reduxjs/toolkit/query";
import { Bell } from "lucide-react";
import { Popover } from "radix-ui";
import { z } from "zod";
import { Button } from "@/shared/ui/button";
import { Field, Input } from "@/shared/ui/form";
import { ConfirmDialog } from "@/shared/ui/overlay";
import { formatBankDate } from "@/shared/format";
import {
  notificationsPath,
  notificationPath,
  historyPath,
} from "@/shared/navigation/customer-paths";
import {
  notifications,
  readAll,
  idPath,
  notificationTypes,
  priorities,
  noticeFilters,
  count,
} from "@/shared/http/self-service";
import { istStart, nextDay } from "@/shared/http/history-paths";
import { calendarDay } from "@/shared/http/payment-paths";
import { useCustomer } from "./workspace-context";
import {
  useUnreadCountQuery,
  useNotificationsQuery,
  useNotificationQuery,
} from "./pending-queries";
import { noticeTags, parse } from "./self-service-queries";
import { parseNotice } from "./request-contract";
import { useOperation, useScope, useExpiry } from "./self-service-hooks";
import { Result, ReadState, CheckCurrent } from "./self-service-ui";
import { Filter, PageControls } from "./page-controls";
import { readable } from "./labels";

const options = { refetchOnMountOrArgChange: true };
const initial = { page: 0, pageSize: 20 };
function MarkRead({ item }) {
  const { self, view } = useOperation("notice");
  const scope = useScope();
  async function mark() {
    const id = item?.id;
    await self.run(
      "notice",
      {
        args: {
          path: id ? idPath(notifications, id) + "/read" : readAll,
          method: "POST",
        },
        tags: noticeTags,
        prepare: async (_replay, read) =>
          id
            ? (await read("notification", { id })).data?.read === false
            : Boolean((await read("unreadCount")).data),
        parse: (r) => {
          if (r?.status !== 200) return null;
          if (!id)
            return parse(z.strictObject({ updatedCount: count }), r.data);
          const current = parseNotice(r.data, id);
          return current?.read && current;
        },
        message: id ? "Marked as read." : "Mark all as read confirmed.",
      },
      scope.current,
    );
  }
  if (item?.read || view.unknown) return null;
  return item ? (
    <Button variant="secondary" onClick={mark} disabled={view.busy}>
      Mark read
    </Button>
  ) : (
    <ConfirmDialog
      title="Mark all as read?"
      description="This applies to your entire inbox, including notifications outside these filters."
      confirmLabel="Mark all as read"
      trigger={
        <Button variant="secondary" disabled={view.busy}>
          Mark all as read
        </Button>
      }
      onConfirm={mark}
    />
  );
}
function Status() {
  const { self } = useOperation("notice");
  return (
    <Result kind="notice">
      <CheckCurrent
        kind="notice"
        read={() => self.fresh("unreadCount").then((r) => r.data)}
      />
    </Result>
  );
}
function Notice({ item, detail = false, close }) {
  return (
    <div className="opening-form">
      <div>
        {detail ? (
          <h1>{item.title}</h1>
        ) : (
          <Link
            className="text-link"
            onClick={close}
            to={notificationPath(item.id)}
          >
            {item.title}
          </Link>
        )}
        <p className="muted">
          {item.read ? "Read" : "Unread"} · {readable(item.priority)} priority ·{" "}
          {formatBankDate(item.createdAt, { seconds: true })} IST
        </p>
      </div>
      <p>{item.message}</p>
      {detail && <p>{readable(item.type)}</p>}
      <div className="customer-actions">
        <MarkRead item={item} />
        {detail && item.to && (
          <Link to={item.to} className="text-link">
            {item.to === historyPath ? "View history" : "View related records"}
          </Link>
        )}
      </div>
    </div>
  );
}
function Preview({ close }) {
  const { userId } = useCustomer();
  const query = useNotificationsQuery(
    { userId, params: { page: 0, pageSize: 4 } },
    options,
  );
  const rows = query.currentData?.items;
  const expired = useExpiry(query, rows, "validUntil");
  return (
    <>
      <Status />
      <ReadState query={query} keep label="Refresh preview">
        {rows?.length ? (
          <ul className="customer-rows">
            {rows.map((item) => (
              <li key={item.id}>
                <Notice item={item} close={close} />
              </li>
            ))}
          </ul>
        ) : (
          <p>No notifications yet.</p>
        )}
        {expired && <p role="status">Checking current notifications…</p>}
      </ReadState>
      <Link className="text-link" onClick={close} to={notificationsPath}>
        View all notifications
      </Link>
    </>
  );
}
export function NotificationBell() {
  const { userId } = useCustomer();
  const query = useUnreadCountQuery({ userId }, options);
  const [open, setOpen] = useState(false);
  const last = useRef(0);
  const refresh = () => {
    if (query.isFetching || query.error?.retryAt > Date.now()) return;
    last.current = performance.now();
    void query.refetch();
  };
  useEffect(() => {
    const onFocus = () => {
      if (
        document.visibilityState === "visible" &&
        performance.now() - last.current > 30000
      )
        refresh();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onFocus);
    };
  });
  const num = query.error ? null : query.currentData?.count;
  const label =
    num == null
      ? "Notifications, unread count unavailable"
      : "Notifications, " + num + " unread";
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) refresh();
      }}
    >
      <Popover.Trigger asChild>
        <Button
          className="icon-button self-bell"
          variant="ghost"
          aria-label={label}
        >
          <Bell aria-hidden="true" />
          {num > 0 && <span aria-hidden="true">{num > 99 ? "99+" : num}</span>}
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="menu self-preview"
          align="end"
          sideOffset={8}
          aria-label="Notification preview"
        >
          <h2>Notifications</h2>
          <p role="status">
            {query.error
              ? "Unread count unavailable"
              : num == null
                ? "Checking unread count…"
                : num
                  ? num + " unread"
                  : "No unread notifications"}
          </p>
          <Preview close={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
function Filters({ apply }) {
  const [error, setError] = useState("");
  function submit(event) {
    event.preventDefault();
    const values = Object.fromEntries(
      [...new FormData(event.currentTarget)].filter(([, v]) => v),
    );
    if (
      [values.from, values.until].some(
        (v) => v && !calendarDay.safeParse(v).success,
      )
    )
      return setError("Choose valid dates.");
    const params = { ...initial, ...values };
    if (values.read) params.read = values.read === "true";
    if (values.from) params.from = istStart(values.from);
    if (values.until) params.until = istStart(nextDay(values.until));
    if (!noticeFilters.safeParse(params).success)
      return setError("Choose a start date on or before the end date.");
    setError("");
    apply(params);
  }
  return (
    <form className="customer-panel opening-form" onSubmit={submit}>
      <div className="self-filters">
        <Filter
          label="Read status"
          name="read"
          values={["false", "true"]}
          format={(v) => (v === "true" ? "Read" : "Unread")}
        />
        <Filter label="Priority" name="priority" values={priorities} />
        <Filter
          label="Notification type"
          name="notificationType"
          values={notificationTypes}
        />
        <Field label="From (IST)">
          <Input type="date" name="from" />
        </Field>
        <Field label="Through (IST)">
          <Input type="date" name="until" />
        </Field>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="customer-actions">
        <Button type="submit">Apply filters</Button>
        <Button
          type="reset"
          variant="secondary"
          onClick={() => {
            apply(initial);
            setError("");
          }}
        >
          Reset
        </Button>
      </div>
    </form>
  );
}
export function Notifications() {
  const { userId } = useCustomer();
  const [params, setParams] = useState(initial);
  const query = useNotificationsQuery({ userId, params }, options);
  const data = query.currentData;
  const expired = useExpiry(query, data?.items, "validUntil");
  return (
    <div className="customer-page opening-page">
      <header className="customer-page-header">
        <h1>Notifications</h1>
        <MarkRead />
      </header>
      <Filters apply={setParams} />
      <Status />
      <ReadState query={query} keep>
        {data && !expired && (
          <>
            {data.items.length ? (
              <ul className="customer-panel customer-rows">
                {data.items.map((item) => (
                  <li key={item.id}>
                    <Notice item={item} />
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {Object.keys(params).length > 2
                  ? "No notifications match these filters."
                  : "No notifications to show."}
              </p>
            )}
            <PageControls
              data={data}
              move={(page) => setParams({ ...params, page })}
            />
          </>
        )}
      </ReadState>
    </div>
  );
}
export function Notification() {
  const { notificationId: id } = useParams();
  const { pathname } = useLocation();
  const { userId } = useCustomer();
  const query = useNotificationQuery(
    notificationPath(id) === pathname ? { userId, id } : skipToken,
    options,
  );
  const expired = useExpiry(
    query,
    query.currentData ? [query.currentData] : [],
    "validUntil",
  );
  return (
    <div className="customer-page opening-page">
      <Link className="text-link" to={notificationsPath}>
        Back to notifications
      </Link>
      <Status />
      {query.isUninitialized ? (
        <p>Notification unavailable.</p>
      ) : (
        <ReadState query={query} keep>
          {query.currentData && !expired && (
            <section className="customer-panel">
              <Notice item={query.currentData} detail />
            </section>
          )}
        </ReadState>
      )}
    </div>
  );
}
