# @setting@
#
# A @group@ of @nouns@ that age, reproduce and die.
#
# Run one simulation: Rscript model.R < request.json > answer.json
# request: {"seed": 1, "stopTime": @stopTime@, "reportInterval": @reportInterval@, "parameters": {...}, "individuals": true}
# answer:  {"outputs": {name: [value at each report time]}, "individuals": [{"id": ..., ...}]}

suppressMessages(library(jsonlite))

DEFAULTS <- @defaults@

run_model <- function(seed, stop_time, report_interval, params, want_individuals) {
  set.seed(seed)
  p <- modifyList(DEFAULTS, params)
  n0 <- as.integer(p[["@param:initial_population@"]])
  maturity <- as.integer(p[["@param:maturity@"]])
  p_die_young <- 1 - exp(-as.numeric(p[["@param:mortality_young@"]]))
  p_die_mature <- 1 - exp(-as.numeric(p[["@param:mortality_mature@"]]))
  p_birth <- 1 - exp(-as.numeric(p[["@param:fertility@"]]))
  oldest <- as.integer(p[["@param:max_initial_age@"]])

  id <- seq_len(n0) - 1
  age <- sample(0:oldest, n0, replace = TRUE)
  next_id <- n0

  out_p <- c(); out_m <- c(); out_b <- c(); out_d <- c()
  record <- function(births, deaths) {
    out_p <<- c(out_p, length(age))
    out_m <<- c(out_m, sum(age >= maturity))
    out_b <<- c(out_b, births)
    out_d <<- c(out_d, deaths)
  }

  record(0, 0)
  for (t in seq_len(stop_time)) {
    deaths <- 0
    i <- 1
    while (i <= length(age)) {
      p_die <- if (age[i] < maturity) p_die_young else p_die_mature
      if (runif(1) < p_die) {
        age <- age[-i]
        id <- id[-i]
        deaths <- deaths + 1
      } else {
        i <- i + 1
      }
    }

    births <- 0
    for (i in seq_along(age)) {
      if (age[i] >= maturity && runif(1) < p_birth) births <- births + 1
    }
    age <- age + 1
    if (births > 0) {
      age <- c(age, rep(0, births))
      id <- c(id, next_id + seq_len(births) - 1)
      next_id <- next_id + births
    }

    if (t %% report_interval == 0) record(births, deaths)
  }

  outputs <- list()
  outputs[["@out:population@"]] <- out_p
  outputs[["@out:mature@"]] <- out_m
  outputs[["@out:births@"]] <- out_b
  outputs[["@out:deaths@"]] <- out_d
  answer <- list(outputs = outputs)
  if (want_individuals) {
    answer$individuals <- setNames(data.frame(id, age, as.integer(age >= maturity)), c("id", "@state:age@", "@state:mature@"))
  }
  answer
}

if (sys.nframe() == 0) {
  r <- fromJSON(file("stdin"), simplifyVector = TRUE)
  params <- if (is.null(r$parameters)) list() else r$parameters
  ind <- isTRUE(r$individuals)
  cat(toJSON(run_model(r$seed, r$stopTime, r$reportInterval, params, ind), auto_unbox = TRUE, digits = NA))
}
