# Testing

What the tests check, how a passkey signature can be tested without a
device, and what is only checked by hand.

```sh
cd contracts
forge test                                                            # 53 tests: 49 run, the 4 fork tests are skipped
forge test --match-path "test/*.fork.t.sol" --fork-url <Sepolia RPC>  # the 4 fork tests
cd ../frontend && npm ci && npm test                                  # 7 Vitest tests
```

`make test` and `make test-fork` run the same Foundry commands, the second
one with `SEPOLIA_RPC_URL` from `contracts/.env`. On 2026-12-02 all 53
Foundry tests passed, the fork tests against Sepolia through a public RPC,
and so did the 7 Vitest tests.

## Suite map

| File | Tests | Focus |
|---|---|---|
| `SmartAccount.t.sol` | 12 | v1: valid signature, wrong signer, malformed signature, calls not from the EntryPoint, `execute` and `executeBatch`, prefund, deposit |
| `SecretQuestionAccount.t.sol` | 13 | v2: the same cases, plus the derived key checked against the v2 front end's derivation |
| `PasskeyAccount.t.sol` | 10 | v3: valid assertion, wrong challenge, wrong public key, malformed and empty signatures, access control, prefund |
| `AccountFactory.t.sol` | 7 | predicted address equals deployed address, idempotence, different keys or salts give different addresses |
| `Paymaster.t.sol` | 7 | accepts any operation, EntryPoint-only calls, deposit, owner-only withdrawal |
| `Integration.fork.t.sol` | 2 | a v1 and a v2 operation through the real EntryPoint's `handleOps`, paid by a paymaster |
| `Passkey.fork.t.sol` | 2 | Sepolia's P-256 precompile validates the shared signature, and `PasskeyAccount.validateUserOp` passes through it |
| `frontend/src/lib/webauthn.test.ts` | 7 | public key extraction, DER to `(r, s)`, low-`s` normalization, challenge offsets, the tuple encoding |

## What the suites rely on

- **A bad signature returns 1, never reverts.** ERC-4337 asks accounts to
  return a failure code on a signature mismatch and to revert only on other
  errors, so that an operation can be simulated with a placeholder
  signature. Each account has a test that sends a malformed signature and
  expects `1`.
- **Unit tests use a mock EntryPoint, fork tests the real network.** The
  unit tests call the accounts through `test/mocks/MockEntryPoint.sol`. The
  fork tests deploy fresh contracts on a fork of Sepolia, so the real
  network is untouched. `Integration.fork.t.sol` sends operations through
  the real EntryPoint v0.8, which exercises its hash format, the field
  packing, the prefund and the paymaster refund. `Passkey.fork.t.sol` checks
  the shared signature with the real P-256 precompile. Without
  `--fork-url`, the EntryPoint address has no code and these tests skip
  themselves.
- **One WebAuthn signature, checked on both sides.** Foundry cannot produce
  a P-256 signature. `frontend/scripts/gen-webauthn-vector.mjs` (`make
  vector`) builds one with `@noble/curves` from a fixed key and a fixed
  challenge, in the exact format of a browser authenticator. The result is
  written into `test/fixtures/WebAuthnVector.sol` and into
  `webauthn.test.ts`. A change to the encoding on either side breaks the
  other side's tests.
- **The v2 derivation is pinned the same way.** The key derived from the
  demo answers is fixed in `SecretQuestionAccount.t.sol` and was checked
  against the v2 front end's Vitest test (at tag `v2.0.0`).

## Checked by hand

A complete first use (a new passkey, the `initCode` deploying the account,
`handleOps` on Sepolia) needs a real authenticator and a fresh signature, so
no automated test covers it end to end. It was checked in the browser on
the live site, and every visitor's first click repeats it: the v3 counter
stood at 11 on 2026-12-02.

There is no CI: the tests run locally.
