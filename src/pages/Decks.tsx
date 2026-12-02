import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Domains, Empty, Icon, Modal } from '../components/ui'
import { eur } from '../lib/constants'
import { importText, mainCount, validate } from '../lib/deck'
import { useCatalog, useStore } from '../store'
import { useDeckEconomy } from './DeckEditor'

export default function Decks() {
  const cat = useCatalog()
  const { decks, saveDeck, toast } = useStore()
  const nav = useNavigate()
  const [importing, setImporting] = useState(false)
  const [text, setText] = useState('')
  const [name, setName] = useState('')

  const create = async () => {
    const d = await saveDeck({ name: 'Nuevo mazo', description: '', legend: null, champion: null, cards: [] })
    nav(`/mazos/${d.id}`)
  }

  const doImport = async () => {
    const r = importText(cat, text)
    const legend = r.legend ? cat.byId.get(r.legend) : undefined
    const d = await saveDeck({ name: name.trim() || legend?.name.split(',')[0] || 'Mazo importado', description: '', legend: r.legend, champion: r.champion, cards: r.cards })
    if (r.unknown.length) toast(`${r.unknown.length} cartas no reconocidas: ${r.unknown.slice(0, 3).join(', ')}${r.unknown.length > 3 ? '…' : ''}`)
    nav(`/mazos/${d.id}`)
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Mazos</h1>
          <div className="page-sub">Construye, valida y calcula lo que te falta</div>
        </div>
        <div className="row">
          <button className="btn" onClick={() => setImporting(true)}><Icon name="upload" size={16} /> Importar lista</button>
          <button className="btn primary" onClick={create}><Icon name="plus" size={16} /> Nuevo mazo</button>
        </div>
      </div>

      {decks.length === 0 ? (
        <Empty title="Aún no tienes mazos">Crea uno desde cero o pega una lista para importarla.</Empty>
      ) : (
        <div className="grid-3">
          {decks.map((d) => <DeckTile key={d.id} id={d.id} />)}
        </div>
      )}

      {importing && (
        <Modal narrow onClose={() => setImporting(false)}>
          <div className="modal-body stack" style={{ paddingTop: 22 }}>
            <h2 style={{ fontSize: 22 }}>Importar mazo</h2>
            <p className="muted small" style={{ margin: 0 }}>
              Pega la lista en texto. Admite secciones <span className="kbd">Legend:</span> <span className="kbd">Champion:</span> <span className="kbd">MainDeck:</span> <span className="kbd">Battlefields:</span> <span className="kbd">Runes:</span> <span className="kbd">Sideboard:</span> y líneas tipo <span className="kbd">3 Jinx, Rebel</span>.
            </p>
            <input className="input" placeholder="Nombre del mazo (opcional)" value={name} onChange={(e) => setName(e.target.value)} />
            <textarea className="textarea" style={{ minHeight: 260 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={'Legend:\n1 Jinx, Loose Cannon\n\nChampion:\n1 Jinx, Rebel\n\nMainDeck:\n3 Get Excited!\n…'} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setImporting(false)}>Cancelar</button>
              <button className="btn primary" disabled={!text.trim()} onClick={doImport}>Importar</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

function DeckTile({ id }: { id: string }) {
  const cat = useCatalog()
  const { decks } = useStore()
  const nav = useNavigate()
  const deck = decks.find((d) => d.id === id)!
  const legend = deck.legend ? cat.byId.get(deck.legend) : undefined
  const champion = deck.champion ? cat.byId.get(deck.champion) : undefined
  const issues = useMemo(() => validate(cat, deck).filter((i) => i.level === 'error'), [cat, deck])
  const eco = useDeckEconomy(deck)
  const art = champion?.img ?? legend?.img
  return (
    <button className="deck-tile" onClick={() => nav(`/mazos/${deck.id}`)}>
      <div className="deck-art" style={{ backgroundImage: art ? `url("${art}")` : 'linear-gradient(135deg,#5e5ce6,#0a84ff)' }} />
      <div className="deck-info">
        <div className="row">
          <strong style={{ fontSize: 17 }}>{deck.name}</strong>
          <span className="spacer" />
          <Domains domains={legend?.domains} />
        </div>
        <div className="small muted" style={{ marginTop: 2 }}>{legend?.name ?? 'Sin leyenda'}</div>
        <div className="row wrap" style={{ marginTop: 10, gap: 6 }}>
          {issues.length ? <span className="chip warn">{issues.length} {issues.length === 1 ? 'problema' : 'problemas'}</span> : <span className="chip ok">Legal</span>}
          <span className="chip">{mainCount(deck)} cartas</span>
          <span className="chip">{eur(eco.total)}</span>
          {eco.missingQty > 0 ? <span className="chip err">faltan {eco.missingQty} · {eur(eco.missingCost)}</span> : <span className="chip ok">Lo tienes todo</span>}
        </div>
      </div>
    </button>
  )
}
