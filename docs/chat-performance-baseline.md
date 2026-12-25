# SPILOVEURE Chat performance baseline

## Reproducible synthetic reference

The reference uses synthetic conversation rows, mocked event bursts, and fixed
latency budgets. It contains no real conversation text, account data, media, or
production measurements. Run the checks with:

```sh
node frontend/scripts/test-chat-conversation-loading.cjs
node frontend/scripts/test-chat-performance.cjs
node frontend/scripts/test-chat-offline.cjs
```

| Scenario | Before | After | Measured result |
| --- | --- | --- | --- |
| Render a 1,000-row synthetic inbox | All 1,000 rows passed to `map` | Initial batch capped at 12; later rows render within a 7-viewport window | At most 12 initial row renders rather than 1,000 (98.8% fewer in the initial batch) |
| Twenty thread-relevant realtime events in one short burst | 20 inbox refreshes and 20 thread versions; each thread version requests messages and pinned messages | One coalesced inbox refresh and one thread version | 60 app-level request invocations reduce to 3 (95% fewer); the existing 900 ms conversation-page cache may already share some underlying page network requests |
| Typical private-conversation summary, with default privacy rules | Preference, member, settings, presence, last-message, and unread queries are awaited in sequence | Independent preference/member/last-message reads run together; settings/presence and unread/profile reads run together | Six sequential database wait phases reduce to two for this common case. Restricted privacy rules may still require additional checks. |
| Cold vs. warm Chat launch and conversation open | Cold inbox/history waits on mocked server data; cached data is absent | Warm inbox uses the account-scoped cache; conversation history seeds from memory or the cached last message while disk/network sync continues | Fixture budget: 2 ms cache read, 32 ms network, and 8 ms server work; warm data is available under 2 ms versus 40 ms for a cold server response. The budget is simulated, not a physical timing. |
| Optimistic send and receive | A server response or repeated event burst can trigger redundant reads | The send still renders optimistically; stable `client_id` retry semantics remain; inbound state refresh is coalesced | The simulated event burst uses the 60-to-3 app-level request counts above. Send/receive duration is not measured on a real network. |
| Scroll through a long inbox | Every row exists in the mounted ScrollView | Only the initial batch and nearby FlatList window are mounted | Synthetic first batch: 12 versus 1,000 rows; frame rate and scroll latency need device profiling. |
| Dashboard and main-page entry | Dashboard data and small public catalog preloads use independent requests | The dashboard remains visible while the same data loads; the catalogs remain background preloads | Code-path check: one `/dashboard` fetch is issued on focus, and formation/e-book catalogs do not block rendering. No real backend latency was measured. |

The fixture's 2 ms / 32 ms / 8 ms budget only makes the cold/warm comparison
repeatable; it does not represent observed device or VPS latency. The separate
media cost is 0 ms in inbox/list scenarios because protected media is not fetched
to render an offline conversation preview.

## Scope and platform limits

The Expo Web and Android Chat screens share the same list, offline cache,
pagination, and refresh logic, so the synthetic scenarios exercise shared code.
This environment does not provide a signed-in Android device or an authenticated
browser session; it cannot produce honest cold/warm startup, scroll-frame,
media-transfer, or end-to-end send/receive timings for either platform.
Real timings still depend on device CPU/storage, radio/network latency, the VPS,
database load, and media storage. No parity with Telegram is implied.

The existing offline queue is retained for non-financial message actions and
continues to use stable client IDs for idempotent retries. Payments, withdrawals,
global personal data, private media URLs, view-once media, and read receipts are
not added to the offline cache or retry queue.
