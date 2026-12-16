(() => {
  const main = document.querySelector("main[data-ticket-id]");

  if (!main) {
    return;
  }

  const ticketId = Number(main.dataset.ticketId);
  const initialStatus = main.dataset.ticketStatus;

  if (!Number.isSafeInteger(ticketId) || ticketId <= 0) {
    return;
  }

  const socket = window.io({
    transports: ["websocket"],
  });

  async function getJson(path) {
    const response = await window.fetch(path, {
      credentials: "same-origin",
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error("Actualisation indisponible");
    }

    return response.json();
  }

  async function refreshStatus() {
    try {
      const ticket = await getJson(`/api/tickets/${ticketId}`);

      if (ticket.id !== ticketId) {
        return;
      }

      const validStatuses = [
        "OUVERT",
        "EN_COURS",
        "RESOLU",
        "FERME",
      ];

      if (!validStatuses.includes(ticket.status)) {
        return;
      }

      const badge = document.querySelector("#ticket-status");

      if (badge) {
        badge.textContent = `Statut : ${ticket.status}`;
      }

      const statusForm = document.querySelector("#status-form");

      if (statusForm) {
        // Évite de proposer une ancienne transition.
        statusForm.hidden = ticket.status !== initialStatus;
      }

      const commentForm = document.querySelector("#comment-form");

      if (commentForm) {
        commentForm.hidden = ticket.status === "FERME";
      }

      const claimForm = document.querySelector("#claim-form");

      if (claimForm) {
        claimForm.hidden =
          ticket.status !== "OUVERT"
          || ticket.technicianId !== null;
      }
    } catch {
      // Le contenu existant reste affiché.
    }
  }

  function renderComment(comment) {
    const article = document.createElement("article");
    article.className = "comment";

    const metadata = document.createElement("div");
    metadata.className = "muted";

    const time = document.createElement("time");
    time.dateTime = comment.createdAt;

    const date = new Date(comment.createdAt);

    time.textContent = Number.isNaN(date.getTime())
      ? ""
      : date.toLocaleString("fr-FR", {
          timeZone: "Europe/Paris",
        });

    metadata.append(
      "Auteur : ",
      typeof comment.authorEmail === "string"
        ? comment.authorEmail
        : "Compte supprimé",
      " · ",
      time
    );

    const content = document.createElement("p");
    content.className = "comment-content";
    content.textContent = comment.content;

    article.append(metadata, content);

    return article;
  }

  async function refreshComments() {
    try {
      const comments = await getJson(
        `/api/tickets/${ticketId}/comments`
      );

      if (!Array.isArray(comments)) {
        return;
      }

      const container = document.querySelector("#ticket-comments");

      if (!container) {
        return;
      }

      if (comments.length === 0) {
        const empty = document.createElement("p");
        empty.className = "muted";
        empty.textContent = "Aucun commentaire.";

        container.replaceChildren(empty);
        return;
      }

      container.replaceChildren(
        ...comments.map(renderComment)
      );
    } catch {
      // Les commentaires déjà affichés sont conservés.
    }
  }

  socket.on("connect", async () => {
    try {
      const result = await socket
        .timeout(2500)
        .emitWithAck("ticket:join", { ticketId });

      if (!result?.ok) {
        return;
      }

      // Synchronisation après connexion ou reconnexion.
      await Promise.all([
        refreshStatus(),
        refreshComments(),
      ]);
    } catch {
      // Les tentatives suivantes restent possibles.
    }
  });

  socket.on("ticket:commented", (event) => {
    if (event?.ticketId !== ticketId) {
      return;
    }

    return refreshComments();
  });

  socket.on("ticket:status-changed", (event) => {
    if (event?.ticketId !== ticketId) {
      return;
    }

    return refreshStatus();
  });
})();
