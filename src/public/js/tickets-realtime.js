(() => {
  const socket = window.io({
    transports: ["websocket"],
  });

  const panelSelector = '.panel[aria-label="Liste des tickets"]';

  let refreshing = false;
  let pending = false;

  async function refreshTickets() {
    if (refreshing) {
      pending = true;
      return;
    }

    refreshing = true;

    try {
      do {
        pending = false;

        const url =
          window.location.pathname + window.location.search;

        const response = await window.fetch(url, {
          credentials: "same-origin",
          cache: "no-store",
          headers: {
            Accept: "text/html",
          },
        });

        if (!response.ok || response.redirected) {
          return;
        }

        const html = await response.text();

        const parsed = new window.DOMParser().parseFromString(
          html,
          "text/html"
        );

        const currentPanel = document.querySelector(panelSelector);
        const updatedPanel = parsed.querySelector(panelSelector);

        const currentSubtitle = document.querySelector(".subtitle");
        const updatedSubtitle = parsed.querySelector(".subtitle");

        const currentMetrics = document.querySelector(".dashboard-metrics");
        const updatedMetrics = parsed.querySelector(".dashboard-metrics");

        const paginationSelector =
          ".ticket-pagination, .pagination-empty";

        const currentPagination =
          document.querySelector(paginationSelector);

        const updatedPagination =
          parsed.querySelector(paginationSelector);

        if (!currentPanel || !updatedPanel) {
          return;
        }

        const updatedPanelNode = document.importNode(
          updatedPanel,
          true
        );

        currentPanel.replaceWith(updatedPanelNode);

        if (currentSubtitle && updatedSubtitle) {
          currentSubtitle.textContent = updatedSubtitle.textContent;
        }

        if (currentMetrics && updatedMetrics) {
          currentMetrics.replaceWith(
            document.importNode(updatedMetrics, true)
          );
        }

        if (updatedPagination) {
          const nextPagination = document.importNode(
            updatedPagination,
            true
          );

          if (currentPagination) {
            currentPagination.replaceWith(nextPagination);
          } else {
            updatedPanelNode.after(nextPagination);
          }
        } else if (currentPagination) {
          currentPagination.remove();
        }
      } while (pending);
    } catch {
      // Les données affichées restent disponibles en cas
      // de perte temporaire de connexion.
    } finally {
      refreshing = false;
    }
  }

  socket.on("ticket:created", refreshTickets);

  // Récupère aussi les événements manqués pendant une déconnexion.
  socket.on("connect", refreshTickets);
})();
