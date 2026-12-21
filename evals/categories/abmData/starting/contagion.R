# @setting@
#
# Contagion among randomly mixing @nouns@.
#
# Run one simulation: Rscript model.R < request.json > answer.json
# request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
# answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}

suppressMessages(library(jsonlite))

DEFAULTS <- @defaults@

run_model <- function(seed, stop_time, report_interval, params, want_individuals) {
  set.seed(seed)
  p <- modifyList(DEFAULTS, params)
  n <- as.integer(p[["@param:population@"]])
  initial <- as.integer(p[["@param:initial_infectious@"]])
  contacts <- as.integer(p[["@param:contacts@"]])
  p_trans <- as.numeric(p[["@param:transmission@"]])
  duration <- as.numeric(p[["@param:duration@"]])
  p_recover <- 1 - exp(-1 / duration)

  state <- rep("@value:state:S@", n)
  state[sample.int(n, initial)] <- "@value:state:I@"

  out_s <- c(); out_i <- c(); out_r <- c()
  record <- function() {
    out_s <<- c(out_s, sum(state == "@value:state:S@"))
    out_i <<- c(out_i, sum(state == "@value:state:I@"))
    out_r <<- c(out_r, sum(state == "@value:state:R@"))
  }

  record()
  for (t in seq_len(stop_time)) {
    infectious <- which(state == "@value:state:I@")
    newly <- integer(0)
    for (i in infectious) {
      others <- setdiff(seq_len(n), i)
      met <- others[sample.int(length(others), min(contacts, n - 1))]
      for (j in met) {
        if (state[j] == "@value:state:S@" && !(j %in% newly) && runif(1) < p_trans) newly <- c(newly, j)
      }
    }
    state[newly] <- "@value:state:I@"
    for (i in infectious) {
      if (runif(1) < p_recover) state[i] <- "@value:state:R@"
    }
    if (t %% report_interval == 0) record()
  }

  outputs <- list()
  outputs[["@out:susceptible@"]] <- out_s
  outputs[["@out:infectious@"]] <- out_i
  outputs[["@out:recovered@"]] <- out_r
  answer <- list(outputs = outputs)
  if (want_individuals) {
    answer$individuals <- setNames(data.frame(seq_len(n) - 1, state), c("id", "@state:state@"))
  }
  answer
}

if (sys.nframe() == 0) {
  r <- fromJSON(file("stdin"), simplifyVector = TRUE)
  params <- if (is.null(r$parameters)) list() else r$parameters
  ind <- isTRUE(r$individuals)
  cat(toJSON(run_model(r$seed, r$stopTime, r$reportInterval, params, ind), auto_unbox = TRUE, digits = NA))
}
