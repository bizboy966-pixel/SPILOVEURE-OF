---
name: Operations before activation
description: Eligibility and balance treatment for financial operations by non-activated accounts.
---

Non-activated accounts may use enabled deposits and sends, but cannot withdraw any balance before activation, including confirmed deposits. The « Retrait » action and the special-task earnings « Activer pour retirer » action must use the same activation gate. After activation, the existing withdrawal flow can include eligible task earnings. Keep the CFA deposit wallet, income balance, and dedicated USDT.BEP20 withdrawal balance separate; do not silently combine or convert them.

The balance selector should include XAF, XOF, and crypto assets from the configured catalogs, including zero balances. Do not invent asset codes or add payout networks. Keep the non-activated account's « Échanger » shortcut on « Bientôt disponible » until a functioning crypto-purchase route is specified.

**Why:** The user clarified that activation is required before any withdrawal, including from deposits. They confirmed that « Retrait » and « Activer pour retirer » share the same activation gate and that « Échanger » remains unavailable.

**How to apply:** Enforce the activation gate on the server and use the same user-facing activation prompt from both entry points. Preserve transaction confirmation, provider status, limits, admin disable flags, and separate ledgers; test with simulated payment providers only. Never deploy or make production financial changes without explicit approval.
