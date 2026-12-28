import { useState, type FormEvent } from 'react';
import { COLOURS, LIMITS, SHAPES, type Bot, type BotFields } from '../shared/types.ts';
import { Character } from './character.tsx';
import { Confirm, Dialog } from './dialog.tsx';
import { CloseIcon } from './icons.tsx';
import { ModelOptions } from './model-options.tsx';
import { navigate } from './route.ts';
import { useStore } from './store.ts';

const NEW_BOT: BotFields = { name: '', role: '', shape: 'circle', colour: 'green', model: 'sonnet', instructions: '' };

export function BotPanel({ bot, onClose }: { bot: Bot | null; onClose: () => void }) {
  const store = useStore();
  const [original] = useState<BotFields>(() => {
    if (!bot) return NEW_BOT;
    const { name, role, shape, colour, model, instructions } = bot;
    return { name, role, shape, colour, model, instructions };
  });
  const [fields, setFields] = useState(original);
  const [asking, setAsking] = useState<'discard' | 'fresh' | 'delete' | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');

  const set = (change: Partial<BotFields>) => setFields((current) => ({ ...current, ...change }));
  const changes = Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== original[key as keyof BotFields]),
  ) as Partial<BotFields>;
  const edited = Object.keys(changes).length > 0;
  const dismiss = () => (edited ? setAsking('discard') : onClose());

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setProblem('');
    try {
      if (bot) {
        if (edited) await store.saveBot(bot.id, changes);
      } else {
        navigate(`/bots/${(await store.saveBot(null, fields)).id}`);
      }
      onClose();
    } catch (error) {
      setProblem((error as Error).message);
      setSaving(false);
    }
  }

  return (
    <>
      <Dialog label={bot ? `${bot.name} settings` : 'New bot'} className="panel" onDismiss={dismiss}>
        <form onSubmit={save}>
          <header>
            <h2>{bot ? 'Bot settings' : 'New bot'}</h2>
            <button type="button" className="quiet" aria-label="Close" onClick={dismiss}><CloseIcon /></button>
          </header>
          <div className="panel-fields">
            <div className="panel-character"><Character shape={fields.shape} colour={fields.colour} size="large" /></div>
            <label>Name
              <input value={fields.name} maxLength={LIMITS.name} required pattern=".*\S.*" title="Give the bot a name."
                data-autofocus onChange={(event) => set({ name: event.target.value })} />
            </label>
            <label>Role
              <input value={fields.role} maxLength={LIMITS.role} placeholder="Research"
                onChange={(event) => set({ role: event.target.value })} />
            </label>
            <fieldset>
              <legend>Shape</legend>
              <div className="choices">
                {SHAPES.map((shape) => (
                  <label key={shape} className="choice" title={shape.replace('-', ' ')}>
                    <input type="radio" name="shape" checked={fields.shape === shape} aria-label={shape.replace('-', ' ')}
                      onChange={() => set({ shape })} />
                    <Character shape={shape} colour={fields.colour} size="small" />
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend>Colour</legend>
              <div className="choices">
                {COLOURS.map((colour) => (
                  <label key={colour} className="choice" title={colour}>
                    <input type="radio" name="colour" checked={fields.colour === colour} aria-label={colour}
                      onChange={() => set({ colour })} />
                    <span className={`swatch colour-${colour}`} />
                  </label>
                ))}
              </div>
            </fieldset>
            {!bot && (
              <label>Model
                <select value={fields.model} onChange={(event) => set({ model: event.target.value })}>
                  <ModelOptions current={fields.model} />
                </select>
              </label>
            )}
            <label>Instructions
              <textarea rows={8} value={fields.instructions} maxLength={LIMITS.instructions}
                placeholder="How should this bot behave?"
                onChange={(event) => set({ instructions: event.target.value })} />
            </label>
            {bot && <p className="hint">Changes apply from the next message.</p>}
            {bot && (
              <div className="panel-more">
                <button type="button" onClick={() => setAsking('fresh')}>Start fresh</button>
                <button type="button" className="danger" onClick={() => setAsking('delete')}>Delete</button>
              </div>
            )}
          </div>
          {problem && <p className="problem" role="alert">{problem}</p>}
          <div className="actions">
            <button type="button" onClick={dismiss}>Cancel</button>
            <button type="submit" className="primary" disabled={saving}>Save</button>
          </div>
        </form>
      </Dialog>
      {asking === 'discard' && (
        <Confirm title="Discard changes?" text="Your changes to this bot haven't been saved." action="Discard" danger
          onConfirm={onClose} onCancel={() => setAsking(null)} />
      )}
      {bot && asking === 'fresh' && (
        <Confirm title="Start fresh?" action="Start fresh"
          text={`${bot.name} will forget this conversation. The messages stay saved on this computer, but you won't be able to open them in Outpost yet.`}
          onConfirm={async () => {
            await store.startFresh(bot.id);
            if (edited) setAsking(null); // Keep unsaved changes open.
            else onClose();
          }} onCancel={() => setAsking(null)} />
      )}
      {bot && asking === 'delete' && (
        <Confirm title={`Delete ${bot.name}?`} text="This permanently deletes the bot and all its messages. Your notes on its papers are kept." action="Delete" danger
          onConfirm={async () => { await store.deleteBot(bot.id); onClose(); navigate('/', { replace: true }); }}
          onCancel={() => setAsking(null)} />
      )}
    </>
  );
}
