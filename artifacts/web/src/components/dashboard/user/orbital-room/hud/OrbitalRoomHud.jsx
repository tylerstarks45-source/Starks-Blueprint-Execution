import './orbital-room-hud.css';

function SignalMark() {
  return (
    <span className="genesis-hud__signal" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function OrbitalDiagram() {
  return (
    <span className="genesis-hud__diagram" aria-hidden="true">
      <i className="genesis-hud__diagram-orbit" />
      <i className="genesis-hud__diagram-orbit genesis-hud__diagram-orbit--inner" />
      <i className="genesis-hud__diagram-core" />
      <i className="genesis-hud__diagram-node genesis-hud__diagram-node--one" />
      <i className="genesis-hud__diagram-node genesis-hud__diagram-node--two" />
    </span>
  );
}

export default function OrbitalRoomHud() {
  return (
    <div className="genesis-hud" aria-hidden="true">
      <div className="genesis-hud__edge genesis-hud__edge--left" />
      <div className="genesis-hud__edge genesis-hud__edge--right" />

      <section className="genesis-hud__panel genesis-hud__panel--left">
        <div className="genesis-hud__panel-head">
          <span className="genesis-hud__kicker">GENESIS / 01</span>
          <SignalMark />
        </div>
        <h2>Earth<br />observation</h2>
        <div className="genesis-hud__rule" />
        <div className="genesis-hud__earth-mark">
          <span className="genesis-hud__earth-mark-ring" />
          <span className="genesis-hud__earth-mark-disc" />
          <span className="genesis-hud__earth-mark-sweep" />
        </div>
        <div className="genesis-hud__panel-foot">
          <span>ORBITAL VIEW</span>
          <span className="genesis-hud__crosshair">+</span>
        </div>
      </section>

      <section className="genesis-hud__panel genesis-hud__panel--right">
        <div className="genesis-hud__panel-head">
          <span className="genesis-hud__kicker">PROJECT GENESIS</span>
          <span className="genesis-hud__index">SGG</span>
        </div>
        <h2>ASH<br />anchor</h2>
        <div className="genesis-hud__rule" />
        <div className="genesis-hud__anchor">
          <OrbitalDiagram />
          <span className="genesis-hud__anchor-label">ANCHOR INTERFACE</span>
        </div>
        <div className="genesis-hud__panel-foot">
          <span>COMMAND ROOM</span>
          <span className="genesis-hud__corner-mark" />
        </div>
      </section>

      <div className="genesis-hud__voice" role="presentation">
        <span className="genesis-hud__voice-mark" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
          <i />
        </span>
        <span className="genesis-hud__voice-copy">VOICE INTERFACE</span>
        <span className="genesis-hud__voice-divider" />
        <span className="genesis-hud__voice-target">ASH ANCHOR</span>
        <span className="genesis-hud__voice-end" aria-hidden="true">⌁</span>
      </div>
    </div>
  );
}
