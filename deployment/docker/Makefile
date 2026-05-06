SHELL := /bin/bash

.PHONY: help up down docker-up docker-down

help:
	@echo "Docker Compose (from deployment/docker)"
	@echo "  make docker-up / make up     # Build and start API + frontend"
	@echo "  make docker-down / make down # Stop and remove containers"
	@echo "Same targets exist at repo root: make docker-up / make docker-down"

docker-up up:
	docker compose up --build -d

docker-down down:
	docker compose down
