FROM python:3.11-slim
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libgl1 && rm -rf /var/lib/apt/lists/*
RUN useradd -m -u 1000 user
USER user
ENV PATH=/home/user/.local/bin:$PATH HOST=0.0.0.0 PORT=7860 VBA_DATA=/home/user/data YOLO_CONFIG_DIR=/home/user/.yolo
WORKDIR /home/user/app
RUN pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu
COPY --chown=user requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY --chown=user . .
RUN python -c "from ultralytics import YOLO; YOLO('yolo11n.pt')" || true
EXPOSE 7860
CMD ["python", "run.py"]
