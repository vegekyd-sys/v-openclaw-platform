# Completion delivery across channels

This candidate keeps short answers in their usual delivery path. After 90 seconds, an explicit request for a completion alert, or a later turn in the same account and session, the adapter can close the live work preview and send the result separately. Only final answers are eligible. The preview does not archive reasoning or copy the final answer.

| Channel | Preview and result |
| --- | --- |
| DingTalk | Close the AI card with elapsed time, then send Markdown. Only the requester is mentioned in a group. Expired session webhooks and oversize answers keep the original delivery path. |
| WeCom | Show elapsed time in the live stream and send one Markdown reply. Keep the stream open until delivery is confirmed so it can show the result after a rejection. A lost receipt gets a visible warning without another send. Oversize answers stay inline. Expired streams use the existing proactive route. |
| Telegram | Replace the visible work preview with a compact record and an expandable quotation when public work is available. Use the native durable reply route for the result, preserving the target. |
| Teams | For a personal stream with progress, close the informative update before queuing the answer. Once answer text has been appended the connector keeps the answer inline. Channels without streaming retain native delivery. |

The common policy tracks message IDs per account and session. It does not decide which users can send or receive messages. The connectors continue to own access checks, media, interactive questions, delivery cancellation and destination selection. A fresh reply gives the client a new message event. Client alerts depend on user settings.

## Verification

Run `node --test apps/v-experience/completion-policy.test.mjs` for the portable tests. Use the candidate plan `lab/candidate/channel-completion.plan.json` to test against installed connectors.

The plan makes no runtime changes. It verifies connector file digests before evaluating the relevant functions with local transports. It checks stream ordering and reply counts, including expiry and error paths. It does not verify actual client delivery or device notifications. The four adapters require separate live acceptance before rollout.
