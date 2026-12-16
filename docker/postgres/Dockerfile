# PostgreSQL exactly as published, under this project's name and version. It has a
# Dockerfile so that a release pins the PostgreSQL image it was built with (the upstream
# tag moves), and so the offline bundle can build it for another platform and carry it
# like the other images.
ARG POSTGRES_VERSION=17
FROM postgres:${POSTGRES_VERSION}-alpine
