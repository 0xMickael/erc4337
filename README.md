# erc4337

An Ethereum account that you use with a passkey (Face ID, Touch ID or Windows Hello) instead of a crypto wallet, on the Sepolia test network. The smart account, the paymaster that pays its fees and the bundler that submits its operations are written from scratch, without an account abstraction SDK.

**Live demo: [erc4337.onrender.com](https://erc4337.onrender.com)**

An ordinary Ethereum account is a private key: it signs each transaction itself and pays the fees in ETH. [ERC-4337](https://eips.ethereum.org/EIPS/eip-4337) turns the account into a smart contract. The contract decides what counts as a valid signature, and someone else can submit the transaction and pay for it.

I started this project in the spring of 2026 and built most of it over the summer, to understand account abstraction from the inside. SDKs such as permissionless.js and providers such as Pimlico or Alchemy reduce it to a few calls, and hide the parts I wanted to see: what a bundler actually does, who pays the gas and how they are paid back, and how much freedom an account really has over its own signature. So I wrote each piece myself, and each version changes how the account recognizes its owner. It is a learning project on a test network, not a wallet: the paymaster pays for anyone, and the bundler handles one operation at a time.

## What it does

- **A passkey instead of a wallet.** The first click creates a passkey on the device, and each action is a signature approved with a fingerprint, a face or a PIN. The site never sees the private key; the account stores only the public key.
- **No fees for the visitor.** A paymaster contract pays the gas from a deposit, and the bundler submits the transaction. The visitor needs no ETH and signs no Ethereum transaction.
- **An account that deploys itself.** Its address is known before it exists. The first action deploys the account and runs in the same transaction.
- **Three ways to sign, one shared base.** A base contract runs the ERC-4337 lifecycle and leaves the signature check to each version's account: a private key (v1), a key derived from answers to secret questions (v2), a passkey (v3). All three are deployed on Sepolia; the live site runs v3.

The action itself is deliberately trivial: it adds one to a shared counter.

Left out on purpose: gas estimation, the validation rules that protect a public mempool (ERC-7562), several operations per transaction, key rotation and recovery, and any limit on what the paymaster pays for. [docs/limitations.md](docs/limitations.md) explains each one.

## How it works

```text
  browser                     bundler (Node)                 Sepolia
  ───────                     ──────────────                 ───────
  build the operation,  ───▶  simulate it, then send   ───▶  EntryPoint (canonical, v0.8)
  sign it with the            handleOps and pay the gas       ├─▶ AccountFactory   deploys the account, first use only
  passkey                                                     ├─▶ PasskeyAccount   checks the signature, calls the Counter
                                                              └─▶ Paymaster        agrees to pay; its deposit repays the bundler
```

The visitor signs a *UserOperation*, a description of the action, not an Ethereum transaction. The bundler wraps it in a real transaction to the EntryPoint, signed and paid with its own key. The EntryPoint checks the signature with the account and the payment with the paymaster, runs the action, then repays the bundler from the paymaster's deposit. It is the only contract not written here: every account built for ERC-4337 v0.8 shares this one.

The contracts use Solidity and Foundry, with OpenZeppelin's WebAuthn and P256 libraries for the passkey check. The bundler is a small Node and TypeScript server built on viem, and it also serves the React front end. It runs on Render's free tier, which sleeps when idle, so the first visit can take about 30 seconds. [docs/architecture.md](docs/architecture.md) follows one operation step by step.

## Try it

On the [live site](https://erc4337.onrender.com), click **Create your passkey & start** and approve your device's prompt. The first time, it asks twice: once to create the passkey, once to sign. After that, **Increment the counter** asks once. Each run links to its transaction on Etherscan.

You need a device that supports passkeys, or a phone or security key to sign with. On iPhone and iPad, the demo was tested in Safari. The page remembers the passkey in the browser that created it, so another browser or device gets a new account.

To run the tests (requires [Foundry](https://getfoundry.sh)):

```sh
git clone --recurse-submodules https://github.com/0xMickael/erc4337
cd erc4337/contracts && forge test
```

## Tests

53 Foundry tests. 49 run on a local EVM and cover the three accounts, the factory and the paymaster, including that a bad signature returns a failure code instead of reverting. The other 4 run on a fork of Sepolia: they send v1 and v2 operations through the real EntryPoint, and check a passkey signature with the network's P-256 precompile. The passkey tests share one WebAuthn signature, generated once with `@noble/curves`: the contracts verify it, and 7 Vitest tests check how the browser code parses and encodes it. See [docs/testing.md](docs/testing.md).

## What I learned

- **A wrong signature fails silently.** ERC-4337 asks an account to answer a bad signature with a failure code rather than a revert, so every disagreement between the browser and the contract surfaces as the same `AA24 signature error`. One example: ABI-encoding the WebAuthn fields as a struct adds a 32-byte offset in front, and OpenZeppelin's decoder then rejects every signature. The same recorded signature now runs through both the Solidity and the TypeScript tests, and one test checks that the encoding starts with `r`.
- **A relay that pays for gas must refuse bad operations for free.** In v2, a wrong answer to the secret questions gives a well-formed operation with an invalid signature. Sent as is, it reverts on-chain and the bundler pays for it, so anyone could drain the bundler by typing wrong answers. The bundler now simulates each operation with an `eth_call`, which costs nothing, and sends only those that pass.
- **The bundler's own key is shared state.** Every transaction the bundler sends is signed by one key, whose nonce is read at sending time. Two requests arriving together would read the same nonce, and one of the two transactions would fail. The bundler now sends one transaction at a time, which limits it to about one operation per block. A production bundler packs many operations into each transaction instead.

## Documentation

| Document | Content |
|---|---|
| [docs/architecture.md](docs/architecture.md) | One operation from the browser to the chain, who pays the gas, the contracts, the bundler, hosting and deployed addresses |
| [docs/decisions.md](docs/decisions.md) | Each design decision, the alternatives considered and why |
| [docs/testing.md](docs/testing.md) | The test suites, the shared WebAuthn signature, and what is only checked by hand |
| [docs/limitations.md](docs/limitations.md) | What the project simplifies, and what a production version would need instead |

Every version has a tag and a [release](https://github.com/0xMickael/erc4337/releases). The v2 front end and its write-up are at [`v2.0.0`](https://github.com/0xMickael/erc4337/blob/v2.0.0/docs/v2-auth-by-knowledge.md).

## Feedback

This is a learning project on a test network, and it has not been audited. If you have a question, spot an error, or would design something differently, please [open an issue](https://github.com/0xMickael/erc4337/issues).

## License

MIT, see [LICENSE](LICENSE).
