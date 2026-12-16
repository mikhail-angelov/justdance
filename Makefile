SHELL := /bin/bash
.DEFAULT_GOAL := setup
VPS_HOST := $(shell sed -n 's/^VPS_HOST=//p' .env 2>/dev/null | head -1)
SSH_TARGET ?= $(if $(VPS_HOST),root@$(VPS_HOST))
SITE_DOMAIN ?= $(shell sed -n 's/^SITE_DOMAIN=//p' .env 2>/dev/null | head -1)
R2_PUBLIC_URL ?= $(shell sed -n 's/^R2_PUBLIC_URL=//p' .env 2>/dev/null | head -1)
export SITE_DOMAIN
export SSH_TARGET TRACK
-include .env.r2
export R2_ACCOUNT_ID R2_BUCKET R2_PUBLIC_URL R2_PROFILE
.PHONY: upload-r2 check-r2 deploy-r2 upload-assets check-assets
.PHONY: install deploy setup dev build start process prepare-video previews deploy-previews deploy-track deploy-video deploy-videos password

install:
	bash scripts/deploy.sh install
deploy: install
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
start:
	npm start
process:
	@uv run --python 3.12 --with mediapipe==0.10.21 python scripts/ingest.py $(if $(VIDEO),"$(VIDEO)") $(ARGS)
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
deploy-video:
	bash scripts/deploy.sh video
deploy-videos:
	bash scripts/deploy.sh videos
password:
	@cat "$${MOVE_DATA:-$$HOME/.local/share/move-party}/admin-password"
