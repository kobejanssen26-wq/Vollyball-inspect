"""Alle instellingen van de analyse-engine. Eén plat dataclass-object, opgeslagen als JSON."""
from __future__ import annotations

import json
from dataclasses import MISSING, asdict, dataclass, field, fields
from pathlib import Path
from typing import Any


def _f(default: Any, label: str, group: str, help: str = "", **extra: Any) -> Any:
    meta = {"label": label, "group": group, "help": help, **extra}
    if isinstance(default, list):  # veranderlijke defaults moeten via default_factory
        return field(default_factory=lambda: list(default), metadata=meta)
    return field(default=default, metadata=meta)


@dataclass
class Settings:
    # --- Video ---
    frame_stride: int = _f(2, "Frame sampling (elke N-de frame)", "Video",
                           "1 = elk frame (traag), 2-3 = sneller. Hogere waarde = minder nauwkeurige tracking.", min=1, max=30)
    max_seconds: float = _f(0.0, "Maximaal aantal seconden (0 = alles)", "Video", "Handig om snel te testen.", min=0)
    crop: list = _f([], "Uitsnede [x, y, breedte, hoogte] in pixels (leeg = hele beeld)", "Video",
                    "Gebruik dit als de video een montage is of veel irrelevant beeld bevat.")

    # --- Detectie ---
    model: str = _f("yolo11n.pt", "YOLO-model", "Detectie",
                    "yolo11n.pt (snel) < yolo11s.pt < yolo11m.pt (nauwkeurig, trager). Wordt automatisch gedownload.")
    device: str = _f("auto", "Apparaat", "Detectie", "auto = GPU als beschikbaar, anders CPU. Of: cpu, cuda:0", choices=["auto", "cpu", "cuda:0"])
    imgsz: int = _f(1280, "Detectie-resolutie (imgsz)", "Detectie", "Hoger = betere detectie van kleine/verre spelers, maar trager.", min=320, max=2560)
    conf: float = _f(0.15, "Detectie-confidence (minimum)", "Detectie", "Laagste score die de detector doorgeeft aan de tracker.", min=0.01, max=0.99, step=0.01)
    iou: float = _f(0.5, "NMS IoU", "Detectie", "", min=0.1, max=0.95, step=0.05)
    min_box_height_px: int = _f(25, "Minimale hoogte spelerbox (px)", "Detectie", "Kleinere boxen worden genegeerd.", min=1)

    # --- Tracking (ByteTrack) ---
    track_high_thresh: float = _f(0.3, "Tracker: hoge drempel", "Tracking", "Detecties boven deze score starten/updaten tracks.", min=0.01, max=0.99, step=0.01)
    track_low_thresh: float = _f(0.15, "Tracker: lage drempel", "Tracking", "Tweede associatieronde voor zwakke detecties (occlusie).", min=0.01, max=0.99, step=0.01)
    new_track_thresh: float = _f(0.4, "Tracker: nieuwe track drempel", "Tracking", "Hoger = minder spook-tracks.", min=0.01, max=0.99, step=0.01)
    track_buffer_seconds: float = _f(1.5, "Tracker: geheugen (seconden)", "Tracking", "Hoe lang een verdwenen speler wordt onthouden (occlusie).", min=0.1, max=10, step=0.1)
    match_thresh: float = _f(0.8, "Tracker: match-drempel", "Tracking", "", min=0.1, max=0.99, step=0.05)
    min_track_frames: int = _f(8, "Minimum track-lengte (gesamplede frames)", "Tracking", "Kortere tracks worden als ruis verwijderd.", min=1)

    # --- Kalibratie (veld → bovenaanzicht) ---
    auto_calibrate: bool = _f(True, "Veld automatisch schatten (geen punten klikken)", "Kalibratie",
                              "Schat camerahoek en veld uit de spelers zelf. Een handmatige kalibratie (stap 2) heeft voorrang als die er is.")
    person_height_m: float = _f(1.78, "Aangenomen spelerlengte (m)", "Kalibratie", "Bepaalt de schaal van de automatische schatting.", min=1.4, max=2.2, step=0.01)
    fov_deg: float = _f(70.0, "Gezichtsveld camera, lange zijde (graden)", "Kalibratie",
                        "Telefoon-hoofdcamera ≈ 65–75°. Fout hierin vertekent de afstanden in de diepte.", min=30, max=120, step=1)
    stabilize_camera: bool = _f(True, "Camerabeweging volgen (handheld / pannen / zoomen)", "Kalibratie",
                                "Volgt de achtergrond zodat het bovenaanzicht stabiel blijft als de camera beweegt.")

    # --- Spelerfiltering ---
    court_margin_m: float = _f(1.5, "Marge buiten het veld (meter)", "Spelerfiltering",
                               "Personen verder dan dit buiten het veld (publiek, bank, scheids) worden weggefilterd. Vereist kalibratie.", min=0, max=10, step=0.5)
    filter_outside_court: bool = _f(True, "Filter personen buiten het veld", "Spelerfiltering")
    max_players_per_team: int = _f(6, "Maximaal aantal spelers per team (info)", "Spelerfiltering", "Alleen gebruikt voor waarschuwingen.", min=1, max=12)

    # --- Teams ---
    team_colors: list = _f(["#2f6bff", "#ff3b3b"], "Weergavekleuren team A / B", "Teams", "Alleen voor de weergave.")
    team_names: list = _f(["Team A", "Team B"], "Teamnamen", "Teams")
    team_shirt_colors: list = _f([], "Vaste shirtkleuren team A / B (optioneel, bv. ['#203060','#ffffff'])", "Teams",
                                 "Leeg = automatisch twee kleurgroepen zoeken (k-means).")

    # --- Weergave ---
    animation_speed: float = _f(1.0, "Standaard afspeelsnelheid", "Weergave", "", min=0.25, max=4, step=0.25)
    max_interp_gap_s: float = _f(0.6, "Max. gat voor interpolatie (s)", "Weergave", "Grotere gaten worden niet 'verzonnen' maar verborgen.", min=0.0, max=5, step=0.1)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any] | None) -> "Settings":
        """Negeert onbekende sleutels en valt per veld terug op de default bij een ongeldig type."""
        s = cls()
        for fl in fields(cls):
            if not data or fl.name not in data:
                continue
            v, d = data[fl.name], getattr(s, fl.name)
            try:
                if isinstance(d, bool):
                    v = bool(v)
                elif isinstance(d, int):
                    v = int(v)
                elif isinstance(d, float):
                    v = float(v)
                elif isinstance(d, str):
                    v = str(v)
                elif isinstance(d, list):
                    v = list(v)
            except (TypeError, ValueError):
                continue
            setattr(s, fl.name, v)
        s.validate()
        return s

    def validate(self) -> None:
        self.frame_stride = max(1, self.frame_stride)
        self.imgsz = max(32, self.imgsz)
        if self.crop and len(self.crop) != 4:
            self.crop = []

    @classmethod
    def schema(cls) -> list[dict[str, Any]]:
        out = []
        for fl in fields(cls):
            d = fl.default if fl.default is not MISSING else fl.default_factory()
            typ = "bool" if isinstance(d, bool) else "int" if isinstance(d, int) else "float" if isinstance(d, float) else "list" if isinstance(d, list) else "str"
            out.append({"name": fl.name, "type": typ, "default": d, **fl.metadata})
        return out


def load_settings(path: Path) -> Settings:
    if path.exists():
        return Settings.from_dict(json.loads(path.read_text(encoding="utf-8")))
    return Settings()


def save_settings(path: Path, s: Settings) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(s.to_dict(), indent=2), encoding="utf-8")
