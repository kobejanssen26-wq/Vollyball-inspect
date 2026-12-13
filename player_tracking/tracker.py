"""Multi-object tracking (ByteTrack uit Ultralytics) als losse module, los van de detector."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np

from config.settings import Settings


class _Dets:
    """Minimale NumPy-'Boxes' zoals BYTETracker die verwacht (conf, cls, xywh + boolean indexing)."""

    def __init__(self, xyxy: np.ndarray, conf: np.ndarray, cls: np.ndarray):
        self.xyxy, self.conf, self.cls = xyxy, conf, cls
        self.xywh = np.stack([(xyxy[:, 0] + xyxy[:, 2]) / 2, (xyxy[:, 1] + xyxy[:, 3]) / 2,
                              xyxy[:, 2] - xyxy[:, 0], xyxy[:, 3] - xyxy[:, 1]], axis=1) if len(xyxy) else np.zeros((0, 4), np.float32)

    def __len__(self) -> int:
        return len(self.conf)

    def __getitem__(self, idx):
        return _Dets(self.xyxy[idx], self.conf[idx], self.cls[idx])


class PlayerTracker:
    def __init__(self, s: Settings, fps: float):
        from ultralytics.trackers.byte_tracker import BYTETracker
        eff_fps = fps / max(1, s.frame_stride)
        args = SimpleNamespace(
            track_high_thresh=s.track_high_thresh, track_low_thresh=s.track_low_thresh,
            new_track_thresh=s.new_track_thresh, match_thresh=s.match_thresh, fuse_score=True,
            track_buffer=max(1, int(round(s.track_buffer_seconds * eff_fps))),
        )
        self._t = BYTETracker(args)

    def update(self, dets: np.ndarray, frame: np.ndarray | None = None) -> np.ndarray:
        """dets (N,6) -> (M,6): [x1,y1,x2,y2,track_id,conf] voor tracks die in dit frame een detectie kregen."""
        d = _Dets(dets[:, :4].astype(np.float32), dets[:, 4].astype(np.float32), dets[:, 5].astype(np.float32)) if len(dets) \
            else _Dets(np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, np.float32))
        out = self._t.update(d, frame)
        if out is None or len(out) == 0:
            return np.zeros((0, 6), dtype=np.float32)
        return out[:, [0, 1, 2, 3, 4, 5]].astype(np.float32)
