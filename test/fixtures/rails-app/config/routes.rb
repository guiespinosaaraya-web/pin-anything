Rails.application.routes.draw do
  # Health check used by load balancers
  get "up" => "rails/health#show", as: :rails_health_check
  root "pages#home"

  resources :users, only: [:index, :show, :create] do
    resources :posts, only: :index
    member do
      post :activate
    end
    collection do
      get :search
    end
  end

  resource :profile, only: [:show, :update]

  namespace :api do
    scope "/v1" do
      resources :categories, except: [:new, :edit, :destroy]
      match "ping", via: [:get, :post]
    end
  end
end
