import { useState, useEffect } from 'react';
import type { Hex } from 'viem';
import { config, missingEnv } from './config';
import { getAccountAddress, getCount } from './lib/chain';
import { runPasskeyIncrement, type IncrementOutcome } from './lib/passkeyFlow';
import { isPlatformAuthenticatorAvailable, type Passkey } from './lib/webauthn';
import { friendlyError } from './lib/errors';

const STORAGE_KEY = 'erc4337.v3.passkey';
const REPO_URL = 'https://github.com/0xMickael/erc4337';

function loadPasskey(): Passkey | null {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Passkey;
  } catch {
    return null;
  }
}

export function App() {
  if (missingEnv.length > 0) {
    return <ConfigError missing={missingEnv} />;
  }
  return <AppMain />;
}

type Status =
  | { kind: 'idle' }
  | { kind: 'running' }
  | { kind: 'done'; outcome: IncrementOutcome }
  | { kind: 'error'; message: string; detail: string };

function AppMain() {
  const [passkey, setPasskey] = useState<Passkey | null>(() => loadPasskey());
  const [account, setAccount] = useState<Hex | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [currentCount, setCurrentCount] = useState<bigint | null>(null);
  const [authAvailable, setAuthAvailable] = useState<boolean | null>(null);

  // Best-effort: is a platform authenticator usable here? (false on iOS Chrome/Firefox/Edge.)
  useEffect(() => {
    let cancelled = false;
    isPlatformAuthenticatorAvailable().then((ok) => !cancelled && setAuthAvailable(ok));
    return () => {
      cancelled = true;
    };
  }, []);

  // Read the shared Counter once on load, so the before -> after has context.
  useEffect(() => {
    let cancelled = false;
    getCount()
      .then((c) => !cancelled && setCurrentCount(c))
      .catch(() => {
        /* transient RPC issue: just don't show the live count */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Resolve the counterfactual account address whenever we have a passkey (before any tx).
  useEffect(() => {
    if (!passkey) {
      setAccount(null);
      return;
    }
    let cancelled = false;
    getAccountAddress(passkey.x, passkey.y)
      .then((a) => !cancelled && setAccount(a))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [passkey]);

  const running = status.kind === 'running';

  async function onRun() {
    setStatus({ kind: 'running' });
    try {
      const outcome = await runPasskeyIncrement(passkey);
      setPasskey(outcome.passkey);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(outcome.passkey));
      setCurrentCount(outcome.countAfter);
      setStatus({ kind: 'done', outcome });
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      setStatus({ kind: 'error', message: friendlyError(raw), detail: raw });
    }
  }

  function forgetPasskey() {
    localStorage.removeItem(STORAGE_KEY);
    setPasskey(null);
    setAccount(null);
    setStatus({ kind: 'idle' });
  }

  return (
    <main className="app">
      <header>
        <p className="eyebrow">ERC-4337 demo · Sepolia test network</p>
        <h1>Passkey Wallet</h1>
        <p className="tagline">
          Your device signs with Face ID, Touch ID or Windows Hello, and a real transaction happens
          on Ethereum. You never open a wallet.
        </p>
        <p className="valueprops">
          <span className="badge">No wallet</span>
          <span className="badge">No seed phrase</span>
          <span className="badge">No gas</span>
        </p>

        <details className="how">
          <summary>How it works</summary>
          <ol>
            <li>
              Your browser creates (or reuses) a <strong>passkey</strong>, a P-256 key held by your
              device or your passkey manager. This site never sees the private key.
            </li>
            <li>
              You <strong>sign</strong> a request with your biometrics; the account address is derived
              from the passkey's public key.
            </li>
            <li>
              A <strong>bundler</strong> submits it and a <strong>Paymaster</strong> pays the gas. On
              first use, that same transaction also <strong>deploys your account</strong> (a factory
              + <code>initCode</code>) — no separate step.
            </li>
            <li>
              The result is a real Sepolia transaction, with no wallet extension, no seed phrase and
              no gas.
            </li>
          </ol>
          <p className="muted small">
            Your on-chain account (a <code>PasskeyAccount</code>) stores only your passkey's public key
            (x, y). The page remembers your passkey in this browser only: another browser or device
            gets a new account. The code and documentation are{' '}
            <a href={REPO_URL} target="_blank" rel="noreferrer">
              on GitHub
            </a>
            .
          </p>
        </details>
      </header>

      <section className="card">
        {authAvailable === false && (
          <p className="info">
            This browser reports no built-in passkey authenticator. When the prompt opens, you can
            still use a phone or a security key.
          </p>
        )}

        <p className="account-line">
          {account ? (
            <>
              Your account <code>{account}</code> <span className="badge badge-own">yours</span>
            </>
          ) : (
            <span className="muted">No passkey yet on this browser — your first tap creates one.</span>
          )}
        </p>

        {currentCount !== null && (
          <p className="muted small">
            The shared counter is currently at <strong>{currentCount.toString()}</strong>.
          </p>
        )}

        {!passkey && (
          <p className="note">
            The first time, your device asks twice: once to create the passkey, once to sign. After
            that, once per run.
          </p>
        )}

        <button type="submit" onClick={onRun} disabled={running}>
          {running ? (
            <>
              <span className="spinner" />
              Working…
            </>
          ) : passkey ? (
            'Increment the counter'
          ) : (
            'Create your passkey & start'
          )}
        </button>

        {running && (
          <p className="muted small" style={{ marginTop: '0.75rem' }}>
            Approve the passkey prompt, then wait for the Sepolia block (~15s)…
          </p>
        )}

        {status.kind === 'error' && (
          <>
            <p className="error">{status.message}</p>
            {status.detail !== status.message && (
              <p className="muted small error-detail">{status.detail}</p>
            )}
          </>
        )}

        {status.kind === 'done' && <Result outcome={status.outcome} />}

        {passkey && (
          <div>
            <button type="button" className="linkbtn" onClick={forgetPasskey}>
              Use a different passkey
            </button>
          </div>
        )}
      </section>

      <footer className="small">
        A learning project on the Sepolia test network.{' '}
        <a href={REPO_URL} target="_blank" rel="noreferrer">
          Code and documentation on GitHub
        </a>
      </footer>
    </main>
  );
}

function Result({ outcome }: { outcome: IncrementOutcome }) {
  return (
    <div className="result">
      <div className="counter">
        <span className="counter-before">{outcome.countBefore.toString()}</span>
        <span className="counter-arrow">→</span>
        <span className="counter-after">{outcome.countAfter.toString()}</span>
      </div>
      <p className="muted small" style={{ textAlign: 'center' }}>
        {outcome.deployed
          ? 'Your smart account was created AND the counter incremented — in a single gasless transaction. You signed with your passkey; a bundler sent it and a Paymaster paid the gas.'
          : 'Counter incremented — one gasless transaction, signed with your passkey.'}
      </p>
      <p style={{ textAlign: 'center' }}>
        <a href={`${config.explorerUrl}/tx/${outcome.txHash}`} target="_blank" rel="noreferrer">
          View the transaction ↗
        </a>
      </p>
      <details className="tech">
        <summary>Technical details</summary>
        <p className="muted small">
          Account: <code>{outcome.account}</code>
          {outcome.deployed ? ' (deployed by this transaction)' : ''}
        </p>
        <p className="muted small">
          Passkey public key: <code>{outcome.passkey.x}</code> / <code>{outcome.passkey.y}</code>
        </p>
        <p className="muted small">
          userOpHash: <code>{outcome.userOpHash}</code>
        </p>
        <p className="muted small">
          tx: <code>{outcome.txHash}</code>
        </p>
      </details>
    </div>
  );
}

function ConfigError({ missing }: { missing: string[] }) {
  return (
    <main className="app">
      <section className="card">
        <h2>Missing configuration</h2>
        <p>
          Copy <code>frontend/.env.example</code> to <code>frontend/.env</code> and fill these in:
        </p>
        <ul>
          {missing.map((key) => (
            <li key={key}>
              <code>{key}</code>
            </li>
          ))}
        </ul>
        <p className="muted small">Then restart the dev server (npm run dev).</p>
      </section>
    </main>
  );
}
