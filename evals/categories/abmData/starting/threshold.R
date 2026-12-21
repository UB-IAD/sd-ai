# @setting@
#
# Adoption through accumulated exposure on a ring network with rewired ties.
#
# Run one simulation: Rscript model.R < request.json > answer.json
# request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
# answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}

suppressMessages(library(jsonlite))

DEFAULTS <- @defaults@

build_ties <- function(n, k, rewiring) {
  ties <- vector("list", n)
  for (i in seq_len(n)) ties[[i]] <- integer(0)
  for (i in seq_len(n)) {
    for (d in seq_len(k %/% 2)) {
      j <- ((i - 1 + d) %% n) + 1
      ties[[i]] <- union(ties[[i]], j)
      ties[[j]] <- union(ties[[j]], i)
    }
  }
  for (i in seq_len(n)) {
    for (d in seq_len(k %/% 2)) {
      j <- ((i - 1 + d) %% n) + 1
      if (j %in% ties[[i]] && runif(1) < rewiring) {
        choices <- setdiff(seq_len(n), c(i, ties[[i]]))
        if (length(choices) > 0) {
          new <- choices[sample.int(length(choices), 1)]
          ties[[i]] <- setdiff(ties[[i]], j)
          ties[[j]] <- setdiff(ties[[j]], i)
          ties[[i]] <- c(ties[[i]], new)
          ties[[new]] <- c(ties[[new]], i)
        }
      }
    }
  }
  ties
}

run_model <- function(seed, stop_time, report_interval, params, want_individuals) {
  set.seed(seed)
  p <- modifyList(DEFAULTS, params)
  n <- as.integer(p[["@param:population@"]])
  ties <- build_ties(n, as.integer(p[["@param:ties@"]]), as.numeric(p[["@param:rewiring@"]]))
  threshold <- sample.int(as.integer(p[["@param:max_threshold@"]]), n, replace = TRUE)
  adopted <- rep(FALSE, n)
  adopted[sample.int(n, as.integer(p[["@param:initial_adopters@"]]))] <- TRUE
  exposure <- rep(0, n)

  out_a <- sum(adopted)
  out_n <- 0
  for (t in seq_len(stop_time)) {
    at_start <- adopted
    new <- 0
    for (i in seq_len(n)) {
      if (at_start[i]) next
      exposure[i] <- exposure[i] + sum(at_start[ties[[i]]])
      if (exposure[i] >= threshold[i]) {
        adopted[i] <- TRUE
        new <- new + 1
      }
    }
    if (t %% report_interval == 0) {
      out_a <- c(out_a, sum(adopted))
      out_n <- c(out_n, new)
    }
  }

  outputs <- list()
  outputs[["@out:adopters@"]] <- out_a
  outputs[["@out:new_adopters@"]] <- out_n
  answer <- list(outputs = outputs)
  if (want_individuals) {
    answer$individuals <- setNames(data.frame(seq_len(n) - 1, as.integer(adopted), exposure, threshold), c("id", "@state:adopted@", "@state:exposure@", "@state:threshold@"))
  }
  answer
}

if (sys.nframe() == 0) {
  r <- fromJSON(file("stdin"), simplifyVector = TRUE)
  params <- if (is.null(r$parameters)) list() else r$parameters
  ind <- isTRUE(r$individuals)
  cat(toJSON(run_model(r$seed, r$stopTime, r$reportInterval, params, ind), auto_unbox = TRUE, digits = NA))
}
