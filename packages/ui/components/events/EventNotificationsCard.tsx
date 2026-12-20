"use client";

/**
 * The notification status card: the configured webhook, what it sends and the
 * same single test message the CLI's `notifications test` sends.
 */

import Link from "next/link";
import { useState } from "react";
import { apiJson, errorText } from "../../lib/api";
import { ROUTE } from "../../lib/events";
import { useApi } from "../../lib/useApi";
import type { NotificationTestResponse, NotificationsStatusResponse } from "../../lib/types";
import { Badge, Button, Card, Empty, ErrorNote, Loading, Table, formatDate, formatRelative } from "../ui";

export function EventNotificationsCard() {
  const notifications = useApi<NotificationsStatusResponse>("/api/notifications");
  const [testing, setTesting] = useState(false);
  const [testOutcome, setTestOutcome] = useState<string | null>(null);

  /**
   * The same route the CLI's `notifications test` calls. It sends one synthetic
   * envelope, touches no cursor and records no event: a test that consumed a
   * real event would hide one, and the outcome — accepted or refused — is the
   * whole answer.
   */
  async function sendTestNotification(): Promise<void> {
    setTesting(true);
    setTestOutcome(null);
    try {
      const outcome = await apiJson<NotificationTestResponse>("/api/notifications/test", "POST", {});
      setTestOutcome(
        outcome.ok
          ? "The webhook accepted the test message."
          : `The webhook refused the test message: ${outcome.reason ?? "no reason reported"}`,
      );
    } catch (failure) {
      setTestOutcome(errorText(failure));
    } finally {
      setTesting(false);
      notifications.reload();
    }
  }

  const notificationState = notifications.data?.notifications ?? null;

  return (
        <Card
          title="Notifications"
          subtitle="Send new events to one webhook"
          actions={
            <Badge tone={notificationState?.configured === true ? "ready" : "planned"}>
              {notificationState === null
                ? notifications.loading
                  ? "loading"
                  : "unknown"
                : notificationState.configured
                  ? "configured"
                  : "off"}
            </Badge>
          }
        >
          <details>
            <summary className="small">Webhook status and test</summary>
            {notifications.error !== null && <ErrorNote>{notifications.error}</ErrorNote>}
            {notifications.loading && notificationState === null ? (
              <Loading />
            ) : notificationState === null ? (
              <Empty title="The notification status could not be read">
                Reload the page to try again; the event feed is unaffected.
              </Empty>
            ) : (
              <Table label="Webhook status" style={{ marginTop: 8 }}>
                <tbody>
                  <tr>
                    <td className="small muted">Webhook</td>
                    <td className="small">
                      {notificationState.webhook.configured ? (
                        <span className="mono">{notificationState.webhook.host ?? "configured"}</span>
                      ) : (
                        <>
                          No webhook yet — add one under <Link href={ROUTE.settings}>Settings</Link>.
                          Events wait until you do, then the backlog is delivered.
                        </>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="small muted">Events chosen</td>
                    <td className="small">
                      {notificationState.events.length === 0
                        ? "none chosen, so nothing is sent"
                        : notificationState.events.join(", ")}
                    </td>
                  </tr>
                  <tr>
                    <td className="small muted">Last delivered</td>
                    <td className="small">
                      {notificationState.cursor.updatedAt === null
                        ? "never"
                        : `event #${notificationState.cursor.lastEventId}, ${formatRelative(
                            notificationState.cursor.updatedAt,
                          )} (${formatDate(notificationState.cursor.updatedAt)})`}
                      {notificationState.pending > 0
                        ? ` — ${notificationState.pending} waiting`
                        : ""}
                    </td>
                  </tr>
                  <tr>
                    <td className="small muted">Delivered / failed</td>
                    <td className="small">
                      {notificationState.cursor.delivered} delivered,{" "}
                      {notificationState.cursor.failed} failed
                    </td>
                  </tr>
                  <tr>
                    <td className="small muted">Last failure</td>
                    <td className="small">
                      {notificationState.lastFailure === null
                        ? "none"
                        : `event #${notificationState.lastFailure.eventId} at ${formatDate(
                            notificationState.lastFailure.at,
                          )} — ${notificationState.lastFailure.reason}`}
                    </td>
                  </tr>
                </tbody>
              </Table>
            )}
            <div className="chip-row" style={{ marginTop: 8 }}>
              <Button
                small
                onClick={() => void sendTestNotification()}
                disabled={testing || notificationState?.configured !== true}
              >
                {testing ? "Sending…" : "Send test"}
              </Button>
              {testOutcome !== null && <div className="small muted" role="status">{testOutcome}</div>}
            </div>
          </details>
        </Card>
  );
}
