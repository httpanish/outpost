import { useState, type ReactNode } from 'react';
import type { Status } from '../shared/types.ts';
import { BackIcon } from './icons.tsx';
import { navigate } from './route.ts';
import { useStore } from './store.ts';

export function Settings() {
  const store = useStore();
  const { status } = store;
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    await store.loadStatus(true);
    await store.loadModels();
    setChecking(false);
  }

  return (
    <section className="settings" aria-label="Settings">
      <header className="chat-header">
        <button type="button" className="quiet back" aria-label="Back to bots" onClick={() => navigate('/')}><BackIcon /></button>
        <h1>Settings</h1>
      </header>
      <div className="settings-body">
        <h2>Claude Code</h2>
        <p className="hint">Outpost uses the Claude Code installed on this computer, with your own sign-in.</p>
        {status ? <SetupDetails status={status} /> : <p>{store.statusError ? "Couldn't check Claude Code." : 'Checking…'}</p>}
        <button type="button" onClick={() => void check()} disabled={checking}>{checking ? 'Checking…' : 'Check again'}</button>
        {status && (
          <>
            <h2>Data folder</h2>
            <p className="hint">Your bots and messages are stored here.</p>
            <Copyable text={status.dataFolder} />
          </>
        )}
      </div>
    </section>
  );
}

function SetupDetails({ status }: { status: Status }) {
  if (!status.installed) {
    return (
      <>
        <Facts rows={[['Installed', 'No']]} />
        <p>To install it, run this in a terminal, then check again:</p>
        <Copyable text="npm install -g @anthropic-ai/claude-code" />
      </>
    );
  }
  const signedIn = status.signedIn === null ? 'Unknown' : status.signedIn ? 'Yes' : 'No';
  return (
    <>
      <Facts rows={[
        ['Installed', 'Yes'],
        ['Version', status.version ?? 'Unknown'],
        ['Signed in', signedIn],
        ...(status.plan ? [['Plan', status.plan[0]!.toUpperCase() + status.plan.slice(1)] as [string, string]] : []),
      ]} />
      {!status.versionTested && (
        <>
          <p>This version is older than the one Outpost was tested with, so some things may not work. To update, run:</p>
          <Copyable text="claude update" />
        </>
      )}
      {status.signedIn !== true && (
        <>
          <p>To sign in, run this in a terminal, then check again:</p>
          <Copyable text="claude auth login" />
        </>
      )}
    </>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return <dl>{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>;
}

function Copyable({ text }: { text: string }) {
  const [result, setResult] = useState('');
  return (
    <div className="copyable">
      <code>{text}</code>
      <button type="button" aria-label={`Copy ${text}`} onClick={() => {
        navigator.clipboard.writeText(text).then(() => setResult('Copied'), () => setResult('Select the text to copy it'));
        setTimeout(() => setResult(''), 2500);
      }}>Copy</button>
      <span role="status" className="hint">{result}</span>
    </div>
  );
}
