# Limitations

What the project simplifies on purpose, and what a production version would
need instead. It runs on a test network with no real funds, and it has not
been audited. The reasons behind each choice are in
[decisions.md](decisions.md).

## Bundler

- **No gas estimation.** The front end sets fixed limits: 2,000,000 gas for
  validation on first use, 500,000 afterwards, 300,000 for the call, and
  fees of at most 30 gwei. Generous limits are not free: the EntryPoint
  keeps 10% of the unused execution gas above 40,000 as a penalty. An
  operation that needs more than its limits fails. A production bundler
  offers `eth_estimateUserOperationGas`.
- **No ERC-7562 rules.** A public bundler restricts what validation code may
  do, such as which opcodes and storage it may touch, so that an operation
  that passes simulation cannot fail later because the chain changed. This
  bundler only simulates ([D9]); it has no shared mempool to protect.
- **One operation per transaction, one transaction at a time.** That means
  about one operation per block. The queue is unbounded and lives in one
  process: two bundler instances would race for the same nonce again
  ([D10]). A production bundler packs operations together and manages its
  nonces explicitly.
- **A partial JSON-RPC API.** Only `eth_sendUserOperation`,
  `eth_supportedEntryPoints` and `eth_chainId` exist. `eth_sendUserOperation`
  answers once the transaction is mined and also returns its hash, whereas
  the standard method returns the operation hash at once and lets the client
  poll `eth_getUserOperationReceipt`. An ERC-4337 client library would not
  work with it unchanged.
- **Hand-written packing.** `accountGasLimits`, `gasFees` and
  `paymasterAndData` each pack several values, and the code packs them by
  hand. A mistake there produces an operation the EntryPoint rejects, not an
  error when building it.

## Contracts

- **The paymaster pays for anything.** Anyone can spend its deposit by
  sending operations ([D8]). A production paymaster would require a
  sponsor's signature, limit the calls it pays for, apply a quota, or charge
  the user in a token.
- **The deposit runs out before it is empty.** The EntryPoint accepts an
  operation only if the deposit covers all its gas limits at the maximum
  fee. With the fixed 30 gwei, that is 2.8 million gas, or 0.084 ETH, for a
  first use, and 1.2 million gas, or 0.036 ETH, afterwards. On 2026-12-02
  the v3 paymaster had 0.111 Sepolia ETH left of the 0.15 deposited, so new
  visitors will get `AA31` once it falls below 0.084, unless it is topped
  up or the fees are lowered.
- **No rotation, no recovery.** The owner, the signer and the public key are
  immutable in every version: losing the key, the answers or the passkey
  means losing the account. A production account would let a validated
  operation change its key, and add a recovery path such as a second passkey
  or a guardian.
- **v2's answers are a weak key.** A fast hash of low-entropy answers, behind
  a public address, can be guessed offline; the demo even published its
  answers ([D5]).
- **No upgrades.** Accounts are full contracts, not proxies ([D7]). A fix
  means new accounts at new addresses.

## Front end and hosting

- **One browser, one account.** The page remembers its passkey in
  `localStorage` only ([D11]). Clearing the site's data or switching browser
  or device gives a new account, and there is no way to reach the old one
  from the page. The passkey is saved only after a successful run, so a
  failed first use also leaves its passkey behind.
- **Tied to one domain.** Passkeys belong to `erc4337.onrender.com`. Moving
  the site would leave every existing passkey, and its account, behind.
- **Browser support.** Signing needs an authenticator: the device's own, a
  phone or a security key. On iPhone and iPad, the full flow was tested in
  Safari only. On iOS 26.2, `isUserVerifyingPlatformAuthenticatorAvailable()`
  wrongly returned false in Chrome, Firefox and Edge, so the page now asks
  `getClientCapabilities()` first before showing its "no authenticator"
  hint. The hint never blocks the button.
- **Free hosting.** Render's free tier sleeps when idle, so the first visit
  waits about 30 seconds. The demo keeps working only while the bundler's
  key holds Sepolia ETH and the paymaster's deposit is topped up. Sepolia
  itself will be retired one day, and the demo would then need a redeploy
  on another network.

[D5]: decisions.md#d5--v2-a-key-derived-from-answers-to-secret-questions
[D7]: decisions.md#d7--accounts-deploy-themselves-through-a-create2-factory-v3
[D8]: decisions.md#d8--a-paymaster-that-pays-for-everything
[D9]: decisions.md#d9--the-bundler-simulates-every-operation-before-sending-it
[D10]: decisions.md#d10--one-transaction-in-flight-at-a-time
[D11]: decisions.md#d11--the-browser-remembers-its-passkey-in-localstorage
