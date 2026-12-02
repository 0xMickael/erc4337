# Architecture

How one operation travels from the browser to the chain, and what each
component does on the way. The reasons behind each choice are in
[decisions.md](decisions.md) (D1–D12).

```
contracts/src/
  BaseAccount.sol            the ERC-4337 account lifecycle; the signature check is a hook
  SmartAccount.sol           v1: ECDSA against a fixed owner
  SecretQuestionAccount.sol  v2: ECDSA against a key derived from secret answers
  PasskeyAccount.sol         v3: WebAuthn P-256 against a stored public key
  AccountFactory.sol         v3: CREATE2 factory, deploys accounts inside their first operation
  Paymaster.sol              pays the gas of every operation
  Counter.sol                the demo target
  interfaces/                PackedUserOperation, IAccount, IPaymaster, a minimal IEntryPoint
bundler/src/                 Node + TypeScript + viem: JSON-RPC server, also serves the front end
frontend/src/                React + Vite: passkey creation, operation building, WebAuthn encoding
```

## What ERC-4337 changes

An ordinary account (an EOA) fuses three roles: its key signs the
transaction, the protocol checks that secp256k1 signature, and the same
account pays the gas in ETH. ERC-4337 separates them:

| Question | Ordinary account | ERC-4337 |
|---|---|---|
| Who decides whether an action is allowed? | the protocol, with a secp256k1 signature | the account contract, with its own code |
| Who sends the transaction? | the account holder | a bundler, with its own key |
| Who pays the gas? | the account holder | the account, or a paymaster |

Ethereum's cryptography does not change: a transaction signed with
secp256k1 still reaches the network, but it is the bundler's. What moves is
the decision "is this action allowed?", from the protocol into a contract,
which can then accept any scheme it is able to verify. This project uses
that freedom three times.

## One operation, step by step

```
  browser                        bundler                       EntryPoint (Sepolia)
  ───────                        ───────                       ────────────────────
  1. build the UserOperation
  2. getUserOpHash ─────────────────────────────────────────▶  (read)
     passkey signs the hash
  3. eth_sendUserOperation ───▶  4. simulate handleOps ─────▶  (eth_call, no transaction)
                                 5. send handleOps ─────────▶  6. validation phase
                                    (signed and paid                deploy the account if needed
                                     with its own key)              account.validateUserOp
                                                                    paymaster.validatePaymasterUserOp
                                                                    check the paymaster's deposit
                                                                 7. execution phase
                                                                    account.execute → Counter.increment
                                                                    pay the bundler from the deposit
  8. ◀──────────────────────── { userOpHash, txHash }
```

1. The browser builds a `PackedUserOperation`: the sender (the account), its
   nonce, the call to run (`execute(counter, 0, increment())`), gas limits,
   the paymaster, and on first use an `initCode`.
2. It asks the EntryPoint for the operation's hash, `getUserOpHash`, and the
   passkey signs that hash. The hash is never recomputed by hand.
3. It posts the operation to the bundler.
4. The bundler simulates `handleOps` with `eth_call`. If the simulation
   reverts, it rejects the operation and sends nothing ([D9]).
5. Otherwise it sends `handleOps([op], beneficiary)`, a real transaction
   signed and paid with its own key, the beneficiary being itself.
6. The EntryPoint validates first. If the sender has no code, it calls the
   factory with the `initCode`. It then asks the account whether the
   signature is valid, asks the paymaster whether it will pay, and checks
   that the paymaster's deposit covers the maximum cost.
7. Then it executes: the account calls `Counter.increment()`, and the
   EntryPoint takes the actual cost from the paymaster's deposit and pays it
   to the bundler.
8. The bundler waits for the receipt and returns both hashes ([D10]).

The account never sends anything by itself; it only answers the EntryPoint.
The Counter sees the account's address as `msg.sender`, not the bundler's
or the visitor's. The EntryPoint validates every operation of a bundle
before executing any. If a validation fails on-chain, the whole `handleOps`
reverts and the bundler pays for the gas used, which on first use includes
deploying the account. This is why the bundler simulates first ([D9]).

## Who pays the gas

There are two payments:

- **The network fee of `handleOps`.** It is a normal transaction, so the
  bundler pays it in ETH, always.
- **The bundler's refund.** At the end of `handleOps`, the EntryPoint repays
  the bundler from a deposit it holds: the paymaster's when the operation
  names one, as here, or the account's own deposit otherwise
  (`_payPrefund` in `BaseAccount`).

| Actor | Needs ETH? | Why |
|---|---|---|
| Visitor | no | signs with a passkey, pays nothing |
| Account | only without a paymaster | it would fund its own refund |
| Bundler | always | signs and pays for the `handleOps` transaction |
| Paymaster | a deposit at the EntryPoint | the bundler is repaid from it |

Account abstraction removes the need for ETH for the visitor, not for
everyone: the bundler and the paymaster hold it instead.

## The accounts

```
BaseAccount (abstract)
  validateUserOp   _validateSignature, then _payPrefund
  execute, executeBatch, addDeposit, getDeposit
  _validateSignature   hook: is this signature valid?
  _authorizedAdmin     hook: who may call execute directly, besides the EntryPoint?
   │
   ├─ SmartAccount (v1)            ECDSA, recovered address == owner     admin: the owner
   ├─ SecretQuestionAccount (v2)   ECDSA, recovered address == signer    admin: the signer
   └─ PasskeyAccount (v3)          WebAuthn P-256 against (x, y)         admin: none
```

`BaseAccount` sets the rules every version inherits ([D3]):

- Only the EntryPoint may call `validateUserOp`.
- A bad signature returns `1`; it never reverts. A malformed signature is a
  bad signature too, which is why the accounts use `ECDSA.tryRecover` and
  `WebAuthn.tryDecodeAuth`, never variants that revert.
- `execute` and `executeBatch` accept calls from the EntryPoint or from the
  version's admin.
- The authority is immutable: there is no function to change the owner, the
  signer or the public key.

v1 and v2 recover the signer from the hash with the EIP-191 prefix
(`toEthSignedMessageHash(userOpHash)`, [D4]). v2's signer is the address of
a key the browser derives from answers to secret questions ([D5]).

### PasskeyAccount (v3)

The account stores the passkey's public key `(x, y)` as immutables. A
passkey does not sign `userOpHash` itself. The authenticator signs its own
envelope, `sha256(authenticatorData || sha256(clientDataJSON))`, and the
hash appears inside `clientDataJSON` as the `challenge`, encoded in
base64url. `WebAuthn.verify` checks the whole envelope ([D6]):

```solidity
(bool ok, WebAuthn.WebAuthnAuth calldata auth) = WebAuthn.tryDecodeAuth(userOp.signature);
if (!ok) return SIG_VALIDATION_FAILED;
return WebAuthn.verify(bytes.concat(userOpHash), auth, i_pubKeyX, i_pubKeyY)
    ? SIG_VALIDATION_SUCCESS : SIG_VALIDATION_FAILED;
```

- The type must be `webauthn.get`, and the challenge must match
  `userOpHash`, which binds the signature to this operation. The user
  presence and user verification flags must be set, the backup flags must
  be consistent, and the P-256 signature must use the low `s` value.
- Origin and `rpIdHash` are not checked on-chain: OpenZeppelin leaves them
  to the authenticator and the browser.
- P-256 verification uses the EIP-7951 precompile at `0x100` when it exists,
  as on Sepolia, and a Solidity implementation otherwise.
- `_authorizedAdmin()` is `address(0)`: a P-256 key has no Ethereum address,
  so every action goes through a validated UserOperation.

`userOp.signature` is the ABI encoding of the six `WebAuthnAuth` fields as a
top-level tuple: `r`, `s`, `challengeIndex`, `typeIndex`,
`authenticatorData`, `clientDataJSON`. Encoding them as a struct,
`abi.encode(auth)`, adds a 32-byte offset word in front, and the decoder
then rejects every signature. A test checks that the first word is `r`.

### AccountFactory (v3)

```solidity
function createAccount(bytes32 x, bytes32 y, uint256 salt) external returns (PasskeyAccount) {
    address predicted = getAddress(x, y, salt);
    if (predicted.code.length > 0) return PasskeyAccount(payable(predicted));
    return new PasskeyAccount{salt: bytes32(salt)}(entryPoint, x, y);
}
```

The address is computed with CREATE2 from the factory, the salt, and the
account's creation code with its constructor arguments, so it depends on the
passkey. The front end reads it with `getAddress`, an `eth_call`, before the
account exists, and uses it as the operation's sender. On first use the
`initCode` is the factory's address followed by the `createAccount`
calldata, and the EntryPoint runs it just before `validateUserOp` ([D7]).

`createAccount` returns the existing account instead of failing if it is
called again. Each account is a full contract of about 7 KB, so the first
operation costs about 1.5 million more gas, which the paymaster pays like
any other.

### Paymaster and Counter

The paymaster holds a deposit at the EntryPoint; it never sends a
transaction itself. `validatePaymasterUserOp` only checks that the caller is
the EntryPoint and accepts everything, returning an empty context, so
`postOp` is never called ([D8]). `deposit` lets anyone top the deposit up;
`withdrawTo` is reserved to the owner set at deployment, the deployer for
v3.

`Counter` has no ERC-4337 role. It is the target that shows an operation can
call another contract, and its `Incremented` event names the account as the
caller.

## The bundler

A Node and TypeScript server built on viem and Express.

| File | Role |
|---|---|
| `loadEnv.ts`, `config.ts` | read `bundler/.env`, where variables already set win, such as those `make` exports from `contracts/.env`; create the read client and the bundler's wallet client |
| `entryPoint.ts` | the EntryPoint ABI subset: `getUserOpHash`, `handleOps`, `balanceOf`, `getNonce` |
| `userOp.ts` | the `PackedUserOperation` type, hex and bigint conversion, shape checks, and packing helpers used by the v1 client |
| `handler.ts` | `eth_sendUserOperation`: check, hash, simulate, send, wait, one at a time |
| `server.ts` | `POST /rpc`, CORS open to every origin, and the built front end on `GET /*` |
| `client/sendUserOp.ts` | the v1 command-line client (`make client`) |

| Method | Behavior |
|---|---|
| `eth_sendUserOperation` | params `[userOp, entryPoint]`; returns `{ userOpHash, txHash }` once mined |
| `eth_supportedEntryPoints` | returns the configured EntryPoint |
| `eth_chainId` | returns `0xaa36a7` (Sepolia) |

The bundler signs `handleOps` and receives the refunds with its own key.
`OWNER_PRIVATE_KEY` in `.env.example` is only for the v1 command-line
client. The bundler never sees a visitor's key; in v3 it cannot even tell
that a passkey signed the operation. Every send goes through an in-process
queue, so only one `handleOps` is in flight at a time ([D10]).

The JSON fields are hex strings, because JSON has no big integers.
`accountGasLimits`, `gasFees` and `paymasterAndData` pack several values
into one field. The front end packs them by hand
(`frontend/src/lib/userOp.ts`), and the bundler only converts the hex back.
A packing mistake does not crash: it produces an operation the EntryPoint
rejects.

## The front end

`passkeyFlow.ts` runs one increment:

```
[create a passkey if this browser has none]  →  (x, y)
  → sender = factory.getAddress(x, y, 0)          the account may not exist yet
  → build the operation, with an initCode if the sender has no code
  → userOpHash = EntryPoint.getUserOpHash(op)
  → signature = passkey assertion over userOpHash  (the biometric prompt)
  → bundler → handleOps                           deploys the account and increments, on first use
```

- The first click creates the passkey, then signs: two prompts. Later
  clicks sign only: one prompt.
- The `initCode` is included whenever the sender has no code. The page
  saves the passkey only after a successful run, so if a first operation
  fails, the next click creates a new passkey and a new account.
- Gas limits and fees are fixed, not estimated: a verification limit of
  2,000,000 for the deploying operation and 500,000 afterwards, and fees of
  at most 30 gwei with a 2 gwei tip.
- `webauthn.ts` reads `(x, y)` from the new credential's public key,
  converts the authenticator's DER signature to `(r, s)` and lowers `s`
  when needed, since authenticators may return the high value and
  OpenZeppelin rejects it as malleable. It then encodes the tuple.
- The passkey's credential id and public key are kept in `localStorage`
  ([D11]). The page reads the chain directly through its own RPC URL.

## Hosting

One web service on Render's free tier, described in
[render.yaml](../render.yaml) ([D12]). The build compiles the front end into
`frontend/dist` and the bundler into `bundler/dist`; the bundler then serves
both the page and `POST /rpc`, on the same origin.

- **Secrets**: `SEPOLIA_RPC_URL` and `BUNDLER_PRIVATE_KEY` are set in
  Render's dashboard, never in git.
- **Public by design**: the `VITE_*` variables are built into the page.
  `VITE_RPC_URL`, the front end's read-only RPC URL, is also set in the
  dashboard to keep it out of git, but it still ends up in the page.
- **Domain**: passkeys are bound to the site's domain,
  `erc4337.onrender.com`. On another domain, existing passkeys would not
  work and visitors would get new accounts.
- **Cold start**: the free tier sleeps when idle; the first request then
  takes about 30 seconds (27 s measured on 2026-12-02).

## Deployment (Sepolia)

The EntryPoint is the canonical v0.8 contract,
[`0x4337084d9e255ff0702461cf8895ce9e3b5ff108`](https://sepolia.etherscan.io/address/0x4337084d9e255ff0702461cf8895ce9e3b5ff108),
not deployed by this project ([D2]). Every contract below is verified on
Etherscan.

**v3** (live site). Accounts have no fixed address: each passkey's account
is created by its first operation.

| Contract | Address |
|---|---|
| AccountFactory | [`0x28d7291A4D81A2372b923b2aCb87B3e93C84Ac1a`](https://sepolia.etherscan.io/address/0x28d7291A4D81A2372b923b2aCb87B3e93C84Ac1a) |
| Paymaster | [`0x93ba5Cec8f2E500FF54d007c98AE53eEd7a1d314`](https://sepolia.etherscan.io/address/0x93ba5Cec8f2E500FF54d007c98AE53eEd7a1d314) |
| Counter | [`0x3921D645a40d7e1E155d7f58207193976EbAb48d`](https://sepolia.etherscan.io/address/0x3921D645a40d7e1E155d7f58207193976EbAb48d) |

**v2** (secret questions; no longer has a hosted front end).

| Contract | Address |
|---|---|
| SecretQuestionAccount (demo) | [`0xE4c8C009A84E1d279fd5b0e4fB597374d332324C`](https://sepolia.etherscan.io/address/0xE4c8C009A84E1d279fd5b0e4fB597374d332324C) |
| Paymaster | [`0x73B4f9E64A36a82bcCbAE8c44a098446c444C57D`](https://sepolia.etherscan.io/address/0x73B4f9E64A36a82bcCbAE8c44a098446c444C57D) |
| Counter | [`0xb73D44DeaceAdCBf060A11c9f5A22AE9dccb5F1D`](https://sepolia.etherscan.io/address/0xb73D44DeaceAdCBf060A11c9f5A22AE9dccb5F1D) |

**v1** (single owner; deployed before `BaseAccount` existed, from the
`v1.0.0` sources).

| Contract | Address |
|---|---|
| SmartAccount | [`0x6f129556388aA38C1a627ce857c6553F0873Aa87`](https://sepolia.etherscan.io/address/0x6f129556388aA38C1a627ce857c6553F0873Aa87) |
| Paymaster | [`0x317Eda62C69fbE81ed45aC503a06966244239e2c`](https://sepolia.etherscan.io/address/0x317Eda62C69fbE81ed45aC503a06966244239e2c) |
| Counter | [`0x12dF2717B653E9ad32a0d476998D82CBA378d81d`](https://sepolia.etherscan.io/address/0x12dF2717B653E9ad32a0d476998D82CBA378d81d) |

Each version has its own paymaster, so one demo can never spend another's
deposit.

### Running it yourself

Requirements: Foundry and Node.js 18 or newer.

```sh
make install       # submodules, bundler and front end dependencies
```

To deploy a new v3 set (factory, paymaster with its deposit, counter), fill
`contracts/.env` from `.env.example`, then run `make deploy-v3-sim` to
simulate and `make deploy-v3` to broadcast and verify. The script prints the
three addresses.

To run locally, copy `bundler/.env.example` and `frontend/.env.example` to
`.env` in each folder, fill in the addresses and an RPC URL, then start
`make bundler` and `make front` in two terminals. The bundler's key needs
some Sepolia ETH. Browsers treat `localhost` as secure, so passkeys work
there too.

To host it, create the service from `render.yaml`, put the new addresses in
it, and set `SEPOLIA_RPC_URL`, `BUNDLER_PRIVATE_KEY` and `VITE_RPC_URL` in
Render's dashboard.

[D2]: decisions.md#d2--the-canonical-entrypoint-not-my-own
[D3]: decisions.md#d3--one-base-account-the-signature-check-as-a-hook
[D4]: decisions.md#d4--v1-and-v2-sign-the-hash-with-the-eip-191-prefix
[D5]: decisions.md#d5--v2-a-key-derived-from-answers-to-secret-questions
[D6]: decisions.md#d6--v3-openzeppelins-webauthn-and-p256-libraries
[D7]: decisions.md#d7--accounts-deploy-themselves-through-a-create2-factory-v3
[D8]: decisions.md#d8--a-paymaster-that-pays-for-everything
[D9]: decisions.md#d9--the-bundler-simulates-every-operation-before-sending-it
[D10]: decisions.md#d10--one-transaction-in-flight-at-a-time
[D11]: decisions.md#d11--the-browser-remembers-its-passkey-in-localstorage
[D12]: decisions.md#d12--one-web-service-the-bundler-serves-the-front-end
