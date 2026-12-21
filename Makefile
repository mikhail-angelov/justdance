SHELL := /bin/bash
.DEFAULT_GOAL := setup
VPS_HOST := $(shell sed -n 's/^VPS_HOST=//p' .env 2>/dev/null | head -1)
SSH_TARGET ?= $(if $(VPS_HOST),root@$(VPS_HOST))
SITE_DOMAIN ?= $(shell sed -n 's/^SITE_DOMAIN=//p' .env 2>/dev/null | head -1)
R2_PUBLIC_URL ?= $(shell sed -n 's/^R2_PUBLIC_URL=//p' .env 2>/dev/null | head -1)
APP_IMAGE ?= $(shell sed -n 's/^APP_IMAGE=//p' .env 2>/dev/null | head -1)
export SITE_DOMAIN APP_IMAGE R2_PUBLIC_URL
export SSH_TARGET TRACK
r2_writes := upload-r2 upload-assets publish-track publish-clean
ifneq (,$(filter $(r2_writes),$(MAKECMDGOALS)))
-include .env.r2
$(r2_writes): export R2_ACCOUNT_ID := $(R2_ACCOUNT_ID)
$(r2_writes): export R2_BUCKET := $(R2_BUCKET)
$(r2_writes): export R2_PROFILE := $(R2_PROFILE)
endif
.PHONY: upload-r2 check-r2 deploy-r2 upload-assets check-assets
.PHONY: install deploy setup dev build start process prepare-video previews deploy-previews deploy-track password

install:
	bash scripts/deploy.sh install
deploy:
	bash scripts/deploy.sh deploy

setup: public/pose.task
	npm ci
	mkdir -p inbox outbox
public/pose.task:
	curl -fsSL --retry 3 https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task -o $@.tmp
	mv $@.tmp $@
dev:
	npm run dev
build:
	npm run build
.PHONY: e2e
e2e:
	bash scripts/e2e.sh
start:
	npm start
process: public/pose.task
	@uv run --python 3.12 --with mediapipe==0.10.21 python scripts/ingest.py $(if $(VIDEO),"$(VIDEO)") $(ARGS)
.PHONY: publish-track
publish-track:
	python3 scripts/publish_track.py
prepare-video:
	python3 scripts/video.py "$(TRACK)" "$(VIDEO)"
previews:
	python3 scripts/previews.py
check-assets:
	python3 scripts/r2.py --assets --check
upload-assets: public/pose.task
	python3 scripts/r2.py --assets
check-r2:
	python3 scripts/r2.py --check
upload-r2: previews
	python3 scripts/r2.py
deploy-r2:
	bash scripts/deploy.sh r2
deploy-previews:
	bash scripts/deploy.sh previews
deploy-track:
	bash scripts/deploy.sh track
password:
	@cat "$${MOVE_DATA:-$$HOME/.local/share/move-party}/admin-password"

.PHONY: clean-videos publish-clean
local/batch/yolo11n-seg.onnx:
	mkdir -p local/batch
	cd local/batch && curl -fsSL --retry 3 https://huggingface.co/Ultralytics/YOLO11/resolve/main/yolo11n-seg.pt -o yolo11n-seg.pt
	cd local/batch && echo '55ed65c56c91713d23e8402371c6c49a6fd84f257f7dce452e8d70e41dcbe152  yolo11n-seg.pt' | shasum -a 256 -c -
	cd local/batch && uv run --python 3.12 --no-project --with ultralytics==8.4.249 --with onnx --with onnxruntime python -c "from ultralytics import YOLO; YOLO('yolo11n-seg.pt').export(format='onnx', imgsz=(224,384), simplify=False, opset=17)"

clean-videos: local/batch/yolo11n-seg.onnx
	uv run --python 3.12 scripts/clean.py
publish-clean:
	python3 scripts/publish_clean.py
