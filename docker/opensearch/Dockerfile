# OpenSearch with the Korean morphological analyzer (nori).
ARG OPENSEARCH_VERSION=3.10.1
FROM opensearchproject/opensearch:${OPENSEARCH_VERSION}
RUN /usr/share/opensearch/bin/opensearch-plugin install --batch analysis-nori
