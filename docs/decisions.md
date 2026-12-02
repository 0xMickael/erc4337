# Design decisions

Each decision, the alternatives considered and the reason. The project
started in April 2026; v1 was finished in June 2026, v2 and v3 in July
2026. [architecture.md](architecture.md) describes how the result works.

**Goals**: understand ERC-4337 by writing the account, the paymaster and the
bundler myself; keep the account lifecycle the same and change how the
account checks a signature from one version to the next; give visitors a
demo they can use with no wallet and no ETH.

**Non-goals**: a production bundler (shared mempool, ERC-7562 rules, several
operations per transaction), a paymaster policy, account recovery, mainnet.
[limitations.md](limitations.md) describes what the first three would take.

## D1 — No account abstraction SDK

The account, the paymaster and the bundler are written by hand. viem is used
for RPC calls and ABI encoding, OpenZeppelin for cryptographic primitives,
and nothing builds, signs or sends a UserOperation for me.

*Rejected:* permissionless.js with a Pimlico or Alchemy bundler and
paymaster. It would have produced a working demo much sooner, and hidden
exactly the parts this project is about: the UserOperation's packed fields,
its hash, the simulation before sending, and how the bundler gets its gas
back.

## D2 — The canonical EntryPoint, not my own

Accounts talk to the EntryPoint v0.8 already deployed on Sepolia at
`0x4337084d9e255ff0702461cf8895ce9e3b5ff108`, the contract every v0.8
bundler and account on the network uses. `IEntryPoint.sol` declares only the functions
this project calls. The fork tests run against the real contract.

*Rejected:* a local copy of the EntryPoint. Testing my account against my
own EntryPoint would only show that the two agree with each other, not that
the account works on the network.

## D3 — One base account, the signature check as a hook

`BaseAccount` holds everything that does not depend on the signature scheme:
`validateUserOp` (check the signature, then pay the prefund), `execute`,
`executeBatch` and the deposit functions. Each version implements two hooks:
`_validateSignature`, and `_authorizedAdmin`, the address allowed to call
`execute` directly besides the EntryPoint. The base class came with v2, when
a second scheme appeared. v3 then added a different curve by overriding the
two hooks and nothing else.

*Rejected:* copying the v1 account for each version (the security-critical
code would exist three times); one account with a switch between schemes
(one contract carrying the code and storage of every scheme).

## D4 — v1 and v2 sign the hash with the EIP-191 prefix

The account recovers the signer from `toEthSignedMessageHash(userOpHash)`,
the `personal_sign` convention, so a standard `signMessage` call produces the
signature, in viem as in a browser wallet. Since v0.8, where `userOpHash` is
itself an EIP-712 hash, eth-infinitism's reference `SimpleAccount` checks
the signature over it directly. Both conventions are valid as long as the
client and the contract apply the same one; when they do not, every
operation fails with `AA24 signature error`. v3 is not concerned: WebAuthn
has its own format ([D6]).

## D5 — v2: a key derived from answers to secret questions

The browser normalizes the answers (trimmed, lowercase), computes
`keccak256(salt || answers)` and uses the result as a secp256k1 private key.
The account stores only the matching address and sees an ordinary ECDSA
signature. Neither the answers nor the key ever leave the browser.

This is a brain wallet: whoever knows the answers holds the key. The
address is public and keccak256 is fast, so weak answers can be guessed
offline, and the demo even published its own. Making it safer would take
secret high-entropy answers, a slow key derivation (scrypt or Argon2) and a
salt per user. v2 was kept as the experiment it is: authentication by
knowledge, and why it is weak. Its front end and write-up are at tag
[`v2.0.0`](https://github.com/0xMickael/erc4337/blob/v2.0.0/docs/v2-auth-by-knowledge.md).

*Rejected:* sending the answers, or a hash of them, for the contract to
compare. A UserOperation is public, so any secret placed in it is exposed
and can be replayed. A signature reveals nothing and is bound to one
operation.

## D6 — v3: OpenZeppelin's WebAuthn and P256 libraries

`PasskeyAccount` stores the passkey's public key `(x, y)` and hands the
signature to `WebAuthn.verify`, which checks the type of the assertion, the
challenge, the authenticator's flags and the P-256 signature. P256 uses the
EIP-7951 precompile at `0x100` where it exists, as on Sepolia, and a Solidity
implementation elsewhere, so the same contract runs in local tests. The
front end asks for user verification (`userVerification: 'required'`), and
the contract requires the matching flag: a passkey must be unlocked with a
fingerprint, a face or a PIN, not just touched.

*Rejected:* writing the P-256 and WebAuthn checks myself. Elliptic-curve
arithmetic and parsing in Solidity are easy to get subtly wrong, and v3 was
about the account model, not the curve.

## D7 — Accounts deploy themselves through a CREATE2 factory (v3)

v1's account was deployed by a script, and v2 deployed each user's account
through a `POST /deploy` endpoint holding a deployer key. In v3,
`AccountFactory.getAddress(x, y, salt)` gives the address before the account
exists, and the first UserOperation carries an `initCode` that makes the
EntryPoint call `createAccount` just before validation. The server no longer
deploys anything, and the only key it needs is the bundler's own.

- `createAccount` is idempotent: if the account already exists, it returns
  it instead of failing.
- The factory is public, with no check on the caller. eth-infinitism's
  `SimpleAccountFactory` did the same up to v0.7; its v0.8 version accepts
  calls only from the EntryPoint's `SenderCreator`. Without that check,
  anyone can deploy the account of any public key at their own expense,
  and the account still obeys only that passkey.
- The public key is a constructor argument, so it is part of the CREATE2
  init code: the address is a function of the passkey.

*Rejected:* keeping `/deploy` (a server key that deploys for anyone); a proxy
in front of one shared implementation. A proxy would make the first use much
cheaper than the ~7 KB full contract deployed today (about 1.5 million gas,
paid by the paymaster), at the cost of an extra contract and a
`delegatecall` to reason about.

## D8 — A paymaster that pays for everything

`validatePaymasterUserOp` accepts every operation and returns an empty
context, so the EntryPoint never calls `postOp`. A visitor needs nothing to
use the demo.

The cost is that anyone can spend the paymaster's deposit by sending
operations. On a test network that is an accepted risk, and anyone can top
the deposit up through `deposit()`. A real paymaster would require a
signature from a sponsoring server, restrict the calls it pays for, apply a
quota, or charge the user in a token during `postOp`.

## D9 — The bundler simulates every operation before sending it

Before sending, the bundler runs `handleOps` through `eth_call`. If the
simulation reverts (`AA24` for a bad signature, `AA31` for a paymaster
without enough deposit), it rejects the operation and sends nothing. This
came with v2, where a wrong answer is enough to produce an invalid
operation: without the simulation, each one would cost the bundler a
reverted transaction.

*Rejected:* sending blindly (anyone could drain the bundler); the full
ERC-7562 validation rules, which need a tracing node and protect a shared
mempool this bundler does not have. The simulation does not stop an
operation that passes and then fails because the chain changed in between.

## D10 — One transaction in flight at a time

viem reads the bundler's nonce when it sends a transaction, so two requests
arriving together would use the same nonce and one would fail. The handler
chains simulate, send and wait for the receipt through an in-process queue.
Each operation is also simulated on the state left by the previous one, so a
duplicate is rejected by the simulation instead of reverting on-chain.

The bundler then answers only once the transaction is mined, with
`{ userOpHash, txHash }`, which lets the page show the counter's new value
right away.

*Rejected:* managing nonces locally (faster, but a dropped or replaced
transaction leaves a gap to recover from); several operations per
`handleOps`, which is how real bundlers scale but needs a pool of pending
operations.

## D11 — The browser remembers its passkey in `localStorage`

After the first use, the page stores the passkey's credential id and public
key in `localStorage`, and derives the account address from them. There is
no database: Render's free tier has no persistent disk, and a database would
be one more service to run for a demo.

One browser therefore means one account. Clearing the site's data, or
opening it elsewhere, gives a new passkey and a new account; the old account
stays on-chain, unused.

*Rejected:* a server-side table from credential id to public key (state to
host and back up for a demo).

## D12 — One web service: the bundler serves the front end

On Render, the build compiles the React front end and the bundler, and the
bundler serves both the page and `POST /rpc` from the same origin
([render.yaml](../render.yaml)). One URL, no CORS, one service to wake up.
WebAuthn requires HTTPS, which Render provides.

*Rejected:* a static site plus a separate bundler service (two services,
cross-origin calls, and two cold starts on the free tier).

## Possible evolutions

A paymaster that checks a sponsor's signature; several operations per
`handleOps`, with explicit nonce management; gas estimation
(`eth_estimateUserOperationGas`) and `eth_getUserOperationReceipt`; a
recovery path, such as a second passkey or a guardian; accounts behind a
proxy to make the first use cheaper.

[D6]: #d6--v3-openzeppelins-webauthn-and-p256-libraries
